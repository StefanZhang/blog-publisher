import {requireCurrentBase,assertWindowPair} from './asset-window.mjs';
// Trusted controller: source archives are data, never executable publication scripts.
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {verifyFrontendChecks} from './frontend-checks.mjs';
import {mergedRun} from './candidate-run.mjs';
import {sourceStage} from './source-stage.mjs';
import {readProtection,verifyControllerChecks} from './protection.mjs';
import {assertAutoContext,assertAutoEnvironment,assertContentTree,assertMergeApproval,assertPair,assertRemoteCoverage,readSourceTree} from './content-policy.mjs';
import {isChapterMigration,originalChapterChanges,assertOriginalChapterApproval} from './chapter-migration.mjs';
import {assertReadinessApproval} from './content-readiness.mjs';
import {canonicalIds,idsHash,assertLikesPolicy,prepareWorker,publishWorker,verifyReadiness,execute} from './likes-deploy.mjs';
import {forTargets} from './lib/independent-targets.mjs';
import {assertServicesReceipt,readCommentPageKeys,verifyServices} from './services.mjs';
import {publicReceipt,deploymentOrigin} from './receipt.mjs';
import {handoffPayload,publishHandoff} from './cn-handoff.mjs';
import {MANIFEST_PATH} from './lib/delivery-manifest.mjs';
import {atomicJson,checkSeal} from './release/files.mjs';
import {reviewedPair,reviewedRuns} from './reviewed-pair.mjs';
import {protectEnvironments} from './site-preview.mjs';
import {verifiedDelivery} from './lib/verified-delivery.mjs';
const REPO='StefanZhang/blog-publisher';
const readJSON=file=>fs.readFile(file,'utf8').then(JSON.parse);
const policyFile=name=>readJSON(new URL('../'+name,import.meta.url));
async function summary(env,text){if(env.GITHUB_STEP_SUMMARY)await fs.appendFile(env.GITHUB_STEP_SUMMARY,text+'\n');}
async function output(env,data){if(env.GITHUB_OUTPUT)for(const[k,v]of Object.entries(data))await fs.appendFile(env.GITHUB_OUTPUT,k+'='+v+'\n');}
// Keep ordering testable without Cloudflare credentials or a real publication.
export async function publicationSequence(steps,onPhase=()=>{}) {
  for(const name of ['likes','comPreview','cnPreview','services','comProduction','cnHandoff']) {
    onPhase(name);await steps[name]();
  }
}
export function eventMatches(env, sourceCommit) {
  if (!env.SOURCE_EVENT) return true;
  if (env.GITHUB_EVENT_NAME!=='workflow_dispatch' || env.RETRY==='true' ||
      !/^[a-f0-9]{40}$/.test(env.SOURCE_EVENT)) throw Error('Invalid content merge event');
  return env.SOURCE_EVENT===sourceCommit;
}

// A queued event may be replaced by a schedule tick. Both wait for a new,
// policy-eligible pair; duplicate and baseline checks above the call never wait.
export async function pushPair(api, policies, sha, waitForBuilds, {sleep=delay,now=Date.now}={}) {
  const deadline=now()+50*60_000;
  for (;;) {
    const [cn,com]=await Promise.all(['cn','com'].map(target=>mergedRun(api,policies[target],sha)));
    if ((await api('branches/main')).commit.sha!==sha) return null;
    if (cn && com) return {cn,com};
    if (!waitForBuilds) return null;
    if (now()>=deadline) throw Error('Timed out waiting for both push archives; inspect source CI');
    await sleep(30_000);
  }
}

export async function main(env=process.env) {
  assertAutoContext(env);
  const mode=process.argv[2];if(!['inspect','publish'].includes(mode)||env.GITHUB_JOB!==mode)throw Error('Invalid auto publication mode');
  const config=await policyFile('content-policy.json');
  if(!config.enabled){await summary(env,'Content automation is staged but NOT enabled. No deployment.');await output(env,{eligible:false});return;}
  if(config.schema!==1||!['https://stefanzhang-com.pages.dev','https://stefanzhang.com'].includes(config.comVerificationBase)||!/^[a-f0-9]{40}$/.test(config.baselineCommit)||!/^[a-f0-9]{64}$/.test(config.codeTreeSHA256)||config.merger!=='StefanZhang'||config.mergerId!==10293941)throw Error('Unreviewed content policy');
  const policies={cn:await policyFile('policy.json'),com:await policyFile('policy.production.json')};
  const stages=Object.fromEntries(Object.entries(policies).map(([target,policy])=>[target,sourceStage({policy,root:path.resolve('.work',target),readToken:env.SOURCE_READ_TOKEN,ownToken:env.GH_TOKEN})]));
  const api=stages.cn.api;
  const sourceCommit=(await api('branches/main')).commit.sha;
  const maintenance=reviewedPair(env,config,sourceCommit);
  async function protect(){
    if(maintenance)return protectEnvironments('com',policies.com,config,endpoint=>api(endpoint,true),env);
    assertAutoEnvironment(await readProtection(env.GH_TOKEN,REPO),await api('environments/content-auto',true),env.GITHUB_SHA);await verifyControllerChecks(env.GH_TOKEN,REPO,env.GITHUB_SHA);}
  await protect();
  if(!eventMatches(env,sourceCommit)){
    if(mode==='publish')throw Error('Stale publish event');
    await summary(env,'Superseded source event. Nothing deployed.');await output(env,{eligible:false});return;
  }
  const chapterMigration=isChapterMigration(config,sourceCommit);
  if(sourceCommit===config.baselineCommit&&!chapterMigration&&!maintenance){await summary(env,'Reviewed baseline itself is not a new PR. Nothing deployed.');await output(env,{eligible:false});return;}
  if(mode==='publish'&&sourceCommit!==env.EXPECTED_SOURCE)throw Error('Source changed since inspection');
  const tree=commit=>readSourceTree(api,commit);
  const baselineTree=tree(config.baselineCommit);
  const [baseline,current]=await Promise.all([baselineTree,(chapterMigration||maintenance)?baselineTree:tree(sourceCommit)]);
  let source;
  try{source=assertContentTree(baseline,current,config);}catch(error){if(maintenance||mode==='publish')throw error;await summary(env,'Automatic publication blocked: '+error.message);await output(env,{eligible:false});return;}
  const prior=await api('deployments?environment=dual-request&per_page=100',true);
  const duplicate=prior.find(d=>{const p=typeof d.payload==='string'?JSON.parse(d.payload):d.payload;return p?.sourceCommit===sourceCommit;});
  if(mode==='inspect'&&maintenance&&duplicate&&env.RETRY!=='true')throw Error('Maintenance already requested; inspect exact prior run');
  if(mode==='inspect'&&duplicate&&env.RETRY!=='true'){await summary(env,'This source commit already has a publication attempt. Check its final online result; explicit retry required after failure.');await output(env,{eligible:false});return;}
  if(mode==='inspect'&&maintenance&&duplicate){
    const [status]=await api('deployments/'+duplicate.id+'/statuses?per_page=1',true);
    const old=typeof duplicate.payload==='string'?JSON.parse(duplicate.payload):duplicate.payload;
    if(!['com','cn'].every(key=>old[key+'Run']===String(maintenance[key].id)&&
       old[key+'Attempt']===String(maintenance[key].attempt)&&old[key+'Hash']===maintenance[key].hash))
      throw Error('Maintenance retry requires the same two packages');
    if(!['failure','error'].includes(status?.state))throw Error('Inspect the prior controller and verifier before recovery');
  }
  if(mode==='inspect'&&chapterMigration&&duplicate){
    const statuses=await api('deployments/'+duplicate.id+'/statuses?per_page=1',true);
    if(!['failure','error'].includes(statuses[0]?.state)){await summary(env,'Original chapter migration already requested. Retry requires a failed publication.');await output(env,{eligible:false});return;}
  }
  const runs=maintenance?await reviewedRuns(api,policies,config,maintenance)
    :chapterMigration || env.RETRY==='true'
    ? {cn:await stages.cn.currentRun(),com:await stages.com.currentRun()}
    : await pushPair(api,policies,sourceCommit,mode==='inspect');
  if(!runs?.cn||!runs?.com){
    if(mode==='publish')throw Error('Both target builds must remain successful');
    await summary(env,'Builds pending or main advanced. Nothing deployed.');await output(env,{eligible:false});return;
  }
  if(runs.cn.head_sha!==sourceCommit||runs.com.head_sha!==sourceCommit)throw Error('Build targets do not match the same main');
  if(mode==='inspect')await protect();
  const originalFiles=chapterMigration?await originalChapterChanges({api,readTree:tree,currentTree:current,config,commit:sourceCommit}):null;
  const packages={},proofs={};
  await forTargets(['cn','com'],async target=>{
    packages[target]=await stages[target].download(runs[target]);
    const report=name=>readJSON(path.join(packages[target].release,'reports',name));
    const proof=await report('merge-approval.json');
    proofs[target]=proof;
    if(maintenance){
      if(packages[target].record.artifactHash!==maintenance[target].hash)
        throw Error('Requested seal does not match the exact archive');
      assertReadinessApproval(proof,runs[target],config,source);
    } else if(chapterMigration){
      assertReadinessApproval(proof,runs[target],config,source);
      assertOriginalChapterApproval(await report('wardley-merge-approval.json'),runs[target],config,originalFiles);
    } else assertMergeApproval(proof,runs[target],config,source);
  });
  assertPair(packages.cn.record,packages.com.record,source);
  assertWindowPair(packages.cn.record.files,packages.com.record.files);
  if(mode==='publish'||maintenance)await Promise.all(Object.values(packages).map(pkg=>requireCurrentBase(pkg.record)));
  await verifyFrontendChecks(api,proofs.cn,proofs.com,prior,env.GITHUB_SHA);
  const identity={sourceCommit,cnAttempt:String(runs.cn.run_attempt),comAttempt:String(runs.com.run_attempt),cnRun:String(runs.cn.id),comRun:String(runs.com.id),cnHash:packages.cn.record.artifactHash,comHash:packages.com.record.artifactHash};
  if(mode==='inspect') {
    if((await api('branches/main')).commit.sha!==sourceCommit)throw Error('Source changed before recording a publication request');
    const ledger=await api('deployments',true,{ref:env.GITHUB_SHA,environment:'dual-request',auto_merge:false,required_contexts:[],transient_environment:true,payload:identity,description:'Owner-authorized site: paired builds awaiting automated acceptance'});
    await api('deployments/'+ledger.id+'/statuses',true,{state:'queued',log_url:'https://github.com/'+REPO+'/actions/runs/'+env.GITHUB_RUN_ID,description:'Content/tree/merge provenance checked; publication pending'});
    await output(env,{eligible:true,...identity,ledgerId:ledger.id});
    await summary(env,'Owner-authorized site accepted. Source '+sourceCommit+'. Two sealed target packages; no rebuild.');return;
  }
  if(env.CN_ATTEMPT!==identity.cnAttempt||env.COM_ATTEMPT!==identity.comAttempt||env.CN_HASH!==identity.cnHash||env.COM_HASH!==identity.comHash||env.CN_RUN!==identity.cnRun||env.COM_RUN!==identity.comRun)throw Error('Inspected paired package identity changed');
  if(!/^[a-f0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID||'')||!env.CLOUDFLARE_API_TOKEN||(!maintenance&&!env.CLOUDFLARE_LIKES_API_TOKEN))throw Error('Missing content-auto environment credentials');
  if(maintenance&&env.CLOUDFLARE_LIKES_API_TOKEN)throw Error('Site-only publication must not receive a Worker credential');
  const receipt={schema:1,controllerRun:env.GITHUB_RUN_ID,controllerAttempt:Number(env.GITHUB_RUN_ATTEMPT),controllerCommit:env.GITHUB_SHA,...identity,comBase:config.comVerificationBase,status:'started',passed:false,targets:{},failures:[]};
  if(maintenance)receipt.mode='reviewed-maintenance';
  await fs.mkdir('.work',{recursive:true});
  let phase='likes';
  async function recheck(){
    await protect();
    if(maintenance)await reviewedRuns(api,policies,config,maintenance);
    if((await api('branches/main')).commit.sha!==sourceCommit)throw Error('Source main advanced; refusing stale promotion');
  }
  function wrangler(args,cwd,token){return execute('npx',['--yes','wrangler@4.45.0',...args],{cwd,env:{PATH:env.PATH,HOME:env.HOME,CI:'true',NO_COLOR:'1',WRANGLER_SEND_METRICS:'false',WRANGLER_LOG_PATH:path.resolve('.work/wrangler-private.log'),CLOUDFLARE_API_TOKEN:token,CLOUDFLARE_ACCOUNT_ID:env.CLOUDFLARE_ACCOUNT_ID}});}
  async function upload(target,branch){await recheck();const out=wrangler(['pages','deploy',packages[target].release+'/site','--project-name=stefanzhang-com','--branch='+branch,'--commit-hash='+sourceCommit,'--commit-message=Source-CI-'+runs[target].id],process.cwd(),env.CLOUDFLARE_API_TOKEN);const matches=[...new Set(out.match(/https:\/\/[a-f0-9]{8,32}\.stefanzhang-com\.pages\.dev/g)||[])];if(matches.length!==1)throw Error('Cannot identify fixed Pages deployment');return deploymentOrigin(matches[0]);}
  // Read-only HTTP verification does not need the credentials used for upload.
  const verifyCommand=(...args)=>execute(process.execPath,['scripts/release/verify.mjs',...args],{
    env:{PATH:env.PATH,LANG:'C.UTF-8'}
  });
  async function verifyPages(target,fixedURL,origin){
    const {release,record}=packages[target];
    verifyCommand(release,'--base',fixedURL,'--paired',origin);
    const fixed=await readJSON(path.join(release,'verified-fixed.json'));
    const alias=await readJSON(path.join(release,'verified-static.json'));
    const routes=(await readJSON(path.join(release,'legacy-urls.json'))).length;
    assertRemoteCoverage(fixed,record,fixedURL,routes);
    assertRemoteCoverage(alias,record,origin,routes);
    if(fixed.scope!=='static'||alias.scope!=='static')throw Error('Wrong Pages acceptance scope');
    return {fixed,alias};
  }
  async function preview(target){
    const fixedURL=await upload(target,'release-preview');
    const {fixed,alias}=await verifyPages(target,fixedURL,policies[target].previewOrigin);
    for(const base of [fixedURL,alias.base]){const r=await fetch(base+'/',{redirect:'manual',signal:AbortSignal.timeout(20000)});await r.body?.cancel();if(r.status!==200||!r.headers.get('x-robots-tag')?.split(/[,\s]+/).includes('noindex'))throw Error('Preview indexing guard failed');}return {fixedURL,fixed,alias};}
  try {
    let cnPreview,cnEnv,servicesReceipt,pageKeys;
    await publicationSequence({
    likes:async()=>{
    if(maintenance){
      const ids=canonicalIds(packages.cn.record.contentIds);
      await verifyReadiness(ids);
      receipt.likes={idsSHA256:idsHash(ids),idCount:ids.length,readOnly:true,changed:false};
      return;
    }
    const likesPolicy=assertLikesPolicy(await policyFile('likes-policy.json'));
    const worker=await prepareWorker({root:path.resolve('.work'),record:packages.cn.record,run:runs.cn,api,policy:likesPolicy});
    const cf=async endpoint=>{const response=await fetch('https://api.cloudflare.com/client/v4/accounts/'+env.CLOUDFLARE_ACCOUNT_ID+'/workers/scripts/sfz-likes/'+endpoint,{headers:{Authorization:'Bearer '+env.CLOUDFLARE_LIKES_API_TOKEN},signal:AbortSignal.timeout(30000)});if(!response.ok)throw Error('Worker API HTTP '+response.status);const b=await response.json();if(b.success!==true)throw Error('Worker API failed');return b.result;};
    receipt.likes=await publishWorker({policy:likesPolicy,ids:canonicalIds(packages.cn.record.contentIds),worker:worker.worker,cf,wrangler:args=>wrangler(args,worker.worker,env.CLOUDFLARE_LIKES_API_TOKEN),verify:verifyReadiness,beforePromote:recheck,skipUnchanged:true});
    },
    comPreview:async()=>{receipt.targets.comPreview=await preview('com');},
    cnPreview:async()=>{cnPreview=await preview('cn');receipt.targets.cnPreview=cnPreview;
    cnEnv={...env,SOURCE_RUN:identity.cnRun,EXPECTED_COMMIT:sourceCommit,EXPECTED_HASH:identity.cnHash,DEPLOYMENT_URL:cnPreview.fixedURL};
    },
    services:async()=>{pageKeys=await readCommentPageKeys(packages.cn.release,packages.cn.record);
    if(maintenance){
      const comKeys=await readCommentPageKeys(packages.com.release,packages.com.record);
      if(JSON.stringify(comKeys)!==JSON.stringify(pageKeys))throw Error('Sealed COM and CN comment routes differ');
    }
    servicesReceipt=await verifyServices({record:packages.cn.record,policy:policies.cn,env:cnEnv,pageKeys});
    if(!servicesReceipt.passed)throw Error('Independent services failed');receipt.services=servicesReceipt;
    },
    comProduction:async()=>{
    if(maintenance){
      assertServicesReceipt(servicesReceipt,{record:packages.cn.record,policy:policies.cn,env:cnEnv,pageKeys});
      for(const target of ['com','cn']){
        const {record,release}=packages[target];
        const {fixed,alias,fixedURL}=receipt.targets[target+'Preview'];
        const routes=(await readJSON(path.join(release,'legacy-urls.json'))).length;
        assertRemoteCoverage(fixed,record,fixedURL,routes);
        assertRemoteCoverage(alias,record,policies[target].previewOrigin,routes);
        if(fixed.scope!=='static'||alias.scope!=='static'||(await checkSeal(release)).artifactHash!==maintenance[target].hash)
          throw Error('Preview scope or seal changed before promotion');
      }
      await requireCurrentBase(packages.cn.record);
    }
    await requireCurrentBase(packages.com.record);const productionURL=await upload('com','main');
    const {fixed,alias:project}=await verifyPages('com',productionURL,'https://stefanzhang-com.pages.dev');
    receipt.targets.com={deploymentURL:productionURL,fixed,project};
    if(config.comVerificationBase==='https://stefanzhang.com'){
      verifyCommand(packages.com.release,'--base',config.comVerificationBase,'--full');
      const proof=await readJSON(path.join(packages.com.release,'verified-full.json'));
      const count=async name=>(await readJSON(path.join(packages.com.release,name+'-urls.json'))).length;
      receipt.targets.com.formal=verifiedDelivery(proof,packages.com.record,runs.com,await count('legacy')+await count('query'));
      const home=await fetch(config.comVerificationBase+'/',{redirect:'manual',signal:AbortSignal.timeout(20000)});
      await home.body?.cancel();
      if(home.status!==200||/noindex/i.test(home.headers.get('x-robots-tag')||''))throw Error('Production homepage status/indexing failed');
    }
    },
    cnHandoff:async()=>{
    if(maintenance){
      const comEnv={...env,SOURCE_RUN:identity.comRun};
      receipt.comServices=await verifyServices({record:packages.com.record,policy:policies.com,env:comEnv,pageKeys});
      assertServicesReceipt(receipt.comServices,{record:packages.com.record,policy:policies.com,env:comEnv,pageKeys});
    }
    await recheck();await requireCurrentBase(packages.cn.record,{handoff:true});
    const publicProof=publicReceipt(packages.cn.record,cnPreview.alias,cnEnv,cnPreview.fixed);
    const handoff=handoffPayload({record:packages.cn.record,alias:cnPreview.alias,fixed:cnPreview.fixed,receipt:publicProof,servicesReceipt,pageKeys,
      manifestBytes:await fs.readFile(path.join(packages.cn.release,'site',MANIFEST_PATH.slice(1))),legacyCount:(await readJSON(path.join(packages.cn.release,'legacy-urls.json'))).length,policy:policies.cn,env:cnEnv});
    receipt.cnDeploymentID=await publishHandoff((endpoint,body)=>api(endpoint,true,body),handoff);
    }
    },name=>{phase=name;console.log('Publication phase: '+name);});
    receipt.status='pages-verified-cn-handoff-ready';receipt.passed=true;
    await summary(env,'Pages target verified; CN handoff ready. This is NOT yet dual-site online success. The independent post-run verifier waits for VPS installation, then checks both sites. COM verification base: '+config.comVerificationBase);
  }catch(error){receipt.status='failed';receipt.failures.push({phase,error:error.message});await summary(env,'Publication failed at '+phase+'. Partial publication is possible; inspect the receipt. No DNS, SQL, SALT or history deletion.');throw error;}
  finally {
    await atomicJson('.work/dual-publication.json',receipt);
    if(/^\d+$/.test(env.LEDGER_ID||''))await api('deployments/'+env.LEDGER_ID+'/statuses',true,{state:receipt.passed?'in_progress':'failure',log_url:'https://github.com/'+REPO+'/actions/runs/'+env.GITHUB_RUN_ID,description:receipt.passed?'Pages verified; waiting for independent CN installation/online checks':'Publication failed; possible partial update; inspect receipt'});
  }
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)main().catch(e=>{console.error(e.message);process.exitCode=1;});
