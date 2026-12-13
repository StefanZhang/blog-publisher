import {createHash} from 'node:crypto';
import {assertBranchProtection} from './policy.mjs';
import {CONTROL_FILES} from './lib/delivery-manifest.mjs';
import {frontendChange,frontendPath} from './frontend-policy.mjs';
export const AUTO_WORKFLOW='StefanZhang/blog-publisher/.github/workflows/publish-content.yml@refs/heads/main';
export const SOURCE='StefanZhang/stefans_blog';
const SHA=/^[a-f0-9]{40}$/;
const gitSha=value=>typeof value==='string'&&SHA.test(value);
export const contentPath=p=>typeof p==='string'&&(/^src\/content\/posts\/[1-9]\d{0,19}\.md$/.test(p)||/^src\/content\/notes\/note-\d{2,10}\.md$/.test(p)||/^assets\/uploads\/(?:[A-Za-z0-9_\-]+\/)*[^/\\\x00-\x1f]+\.(?:png|jpe?g|webp|gif)$/i.test(p));
export const contentChange=f=>contentPath(f.filename)&&!f.previous_filename&&(f.status==='added'||(f.status==='modified'&&f.filename.startsWith('src/content/')));
export async function readSourceTree(api,commit) {
  if(!gitSha(commit))throw Error('Invalid Git commit identity');
  const c=await api('git/commits/'+commit);
  if(c.sha!==commit||!gitSha(c.tree?.sha))throw Error('Invalid Git tree identity');
  const tree=await api('git/trees/'+c.tree.sha+'?recursive=1');
  if(tree.sha!==c.tree.sha)throw Error('Git tree mismatch');
  return tree;
}
export function treeEntries(tree) {
  if(!tree||tree.truncated!==false||!Array.isArray(tree.tree)||!tree.tree.length)throw Error('Incomplete source tree');
  const files=tree.tree.filter(f=>f.type!=='tree');
  if(new Set(files.map(f=>f.path)).size!==files.length)throw Error('Duplicate source tree path');
  for(const f of files){
    if(!gitSha(f.sha)||typeof f.path!=='string'||f.path.startsWith('/')||f.path.split('/').some(v=>!v||v==='.'||v==='..')||
       f.path.includes('\\')||/[\x00-\x1f]/.test(f.path)||f.type!=='blob'||!['100644','100755'].includes(f.mode)||
       ((contentPath(f.path)||frontendPath(f.path))&&f.mode!=='100644'))throw Error('Unsafe source tree entry');
  }
  return files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}
export function codeIdentity(tree) {
  return createHash('sha256').update(JSON.stringify(treeEntries(tree).filter(f=>!contentPath(f.path)).map(({path,mode,sha})=>[path,mode,sha]))).digest('hex');
}
export function assertContentTree(baseline,current,policy) {
  // Keep the entire reviewed code tree pinned, including the initial UI blobs.
  if(codeIdentity(baseline)!==policy.codeTreeSHA256)throw Error('Reviewed code baseline changed');
  const initial=new Map(treeEntries(baseline).map(f=>[f.path,f]));
  const next=new Map(treeEntries(current).map(f=>[f.path,f]));
  for(const name of initial.keys())if(!next.has(name))throw Error('Historical source path deleted');
  const baselineUI=new Map(),currentUI=new Map(),contentIds=[];
  for(const [filename,file] of next) {
    const prior=initial.get(filename);
    const change={filename,status:prior?'modified':'added'};
    if(frontendChange(change)) {
      if(prior)baselineUI.set(filename,prior.sha);
      currentUI.set(filename,file.sha);
    } else if(!contentChange(change)&&(!prior||prior.mode!==file.mode||prior.sha!==file.sha)) {
      throw Error('Code, configuration or historical image changed; maintenance review required');
    }
    if(contentPath(filename)&&filename.startsWith('src/content/'))contentIds.push(filename.split('/').at(-1).slice(0,-3));
  }
  return {baselineUI,currentUI,contentIds:contentIds.sort()};
}
export function assertMergeApproval(proof,run,policy,source) {
  if(proof?.schema!==1||proof.sourceRepo!==SOURCE||proof.sourceCommit!==run.head_sha||proof.sourceRun!==String(run.id)||proof.sourceAttempt!==run.run_attempt||proof.boundaryCommit!==policy.baselineCommit||!Array.isArray(proof.chain)||!proof.chain.length||proof.chain.length>50)throw Error('Missing matching owner-account merge evidence');
  const owner=user=>user?.login===policy.merger&&user.id===policy.mergerId&&user.type==='User';
  let current=run.head_sha;const seen=new Set();
  for(const link of proof.chain) {
    if(link.commit!==current||!gitSha(link.parent)||seen.has(link.commit)||!Number.isSafeInteger(link.pr)||link.pr<1||
       !Number.isFinite(Date.parse(link.mergedAt))||!owner(link.merger)||!Array.isArray(link.files)||!link.files.length||
       link.files.length>500||new Set(link.files.map(f=>f.filename)).size!==link.files.length||
       !link.files.every(f=>contentChange(f)||frontendChange(f)))throw Error('Every intervening change requires an authorized merge and allowed paths');
    if(link.files.some(frontendChange)&&(!source||!owner(link.author)||link.headRepo!==SOURCE||
       !gitSha(link.head)||!link.files.every(f=>gitSha(f.sha))))throw Error('Frontend PR lacks trusted author, branch or blob evidence');
    seen.add(link.commit);current=link.parent;
  }
  if(current!==policy.baselineCommit)throw Error('Unreviewed history between baseline and content PR');
  if(source) {
    // GitHub reports newest first. Rebuild the expected UI in chronological order
    // so a later content-only PR cannot hide a missing or unapproved frontend edit.
    const expected=new Map(source.baselineUI);
    for(const link of [...proof.chain].reverse())for(const file of link.files.filter(frontendChange)) {
      if((file.status==='modified')!==expected.has(file.filename))throw Error('Inconsistent frontend path history');
      expected.set(file.filename,file.sha);
    }
    if(expected.size!==source.currentUI.size||[...expected].some(([name,sha])=>source.currentUI.get(name)!==sha))throw Error('Frontend merge evidence differs from the Git tree');
  }
}
export function assertAutoEnvironment(branch,environment,commit) {
  assertBranchProtection(branch);
  if(branch.commit?.sha!==commit||environment?.name!=='content-auto'||environment.can_admins_bypass!==false||environment.deployment_branch_policy?.protected_branches!==true||environment.deployment_branch_policy?.custom_branch_policies!==false||environment.protection_rules?.some(r=>r.type!=='branch_policy'))throw Error('Automatic content credentials require the protected main-only content-auto environment');
}
export function assertAutoContext(env) {
  if(env.GITHUB_ACTIONS!=='true'||env.GITHUB_REPOSITORY!=='StefanZhang/blog-publisher'||env.GITHUB_REF!=='refs/heads/main'||env.GITHUB_WORKFLOW_REF!==AUTO_WORKFLOW||!['schedule','workflow_dispatch'].includes(env.GITHUB_EVENT_NAME)||!SHA.test(env.GITHUB_SHA||'')||!/^\d+$/.test(env.GITHUB_RUN_ID||'')||!['inspect','publish'].includes(env.GITHUB_JOB))throw Error('Automatic publication requires its exact protected workflow');
}
export function assertPair(cn,com,source) {
  const ids=record=>Array.isArray(record.contentIds)?JSON.stringify([...record.contentIds].sort()):null;
  const expected=ids(cn);
  if(!expected||cn.sourceCommit!==com.sourceCommit||expected!==ids(com)||cn.config.publicationOrigin!=='https://stefanzhang.cn'||
     com.config.publicationOrigin!=='https://stefanzhang.com')throw Error('CN and COM packages must represent the same source commit and content IDs');
  if(source&&(!source.contentIds.length||expected!==JSON.stringify(source.contentIds)))throw Error('Sealed content IDs differ from the Git tree');
}
export function assertRemoteCoverage(proof,record,base,legacyCount) {
  const expected=Object.keys(record.files).filter(n=>!CONTROL_FILES.includes(n)).length;
  if(!proof?.passed||proof.kind!=='remote'||proof.base!==base||proof.releaseHash!==record.artifactHash||proof.failures?.length!==0||proof.filesChecked!==expected||proof.legacyUrlsChecked!==legacyCount||legacyCount<1||!Number.isFinite(Date.parse(proof.verifiedAt))||Date.parse(proof.verifiedAt)>Date.now()||Date.now()-Date.parse(proof.verifiedAt)>15*60000)throw Error('Incomplete or stale remote acceptance');
}
