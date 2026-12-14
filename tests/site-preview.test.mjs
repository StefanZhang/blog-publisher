import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {codeIdentity} from '../scripts/content-policy.mjs';
import {assertSiteDispatch,assertSelection,requireReviewedBuild,protectSite} from '../scripts/site-preview.mjs';

const repo='StefanZhang/blog-publisher';
const owner={...JSON.parse(await readFile(new URL('../content-policy.json',import.meta.url))),enabled:true};
const sha='a'.repeat(40), hash='b'.repeat(64);
const ctx=(t,job)=>({
  PUBLICATION_TARGET:t==='cn'?'stefanzhang.cn':undefined,
  GITHUB_ACTIONS:'true',GITHUB_EVENT_NAME:'workflow_dispatch',
  GITHUB_REPOSITORY:repo,GITHUB_REF:'refs/heads/main',GITHUB_SHA:sha,
  GITHUB_WORKFLOW_REF:repo+'/.github/workflows/publish-'+(t==='com'?'production':'preview')+'.yml@refs/heads/main',
  GITHUB_ACTOR:owner.merger, GITHUB_ACTOR_ID:String(owner.mergerId),GITHUB_TRIGGERING_ACTOR:owner.merger,
  GITHUB_RUN_ID:'211',GITHUB_RUN_ATTEMPT:'2',GITHUB_JOB:job
});
for(const [target,job] of [['com','preview'],['cn','publish']]){
  test(target+' maintenance credentials require both dispatch and rerun owner on exact workflow',()=>{
    const env=ctx(target,job);
    for(const j of ['inspect',job]) assert.doesNotThrow(()=>assertSiteDispatch(target,{...env,GITHUB_JOB:j},owner));
    for(const [key,value] of Object.entries({
      GITHUB_ACTIONS:'false',GITHUB_EVENT_NAME:'pull_request_target',GITHUB_REPOSITORY:'other/repo',
      GITHUB_REF:'refs/heads/review',GITHUB_JOB:'other',GITHUB_ACTOR:'other',GITHUB_ACTOR_ID:'2',
      GITHUB_TRIGGERING_ACTOR:'other',GITHUB_RUN_ID:'latest',GITHUB_RUN_ATTEMPT:'0',GITHUB_SHA:hash,
      GITHUB_WORKFLOW_REF:ctx(target==='com'?'cn':'com',job).GITHUB_WORKFLOW_REF
    })){
      assert.throws(()=>assertSiteDispatch(target,{...env,[key]:value},owner), /owner account/);
      assert.throws(()=>assertSiteDispatch(target,{...env,[key]:undefined},owner),/owner account/);
    }
    assert.throws(()=>assertSiteDispatch(target,{...env,GITHUB_EVENT_NAME:'schedule'},owner));
  });
  test(target+' automatic preview consumes only Pages credentials after inspect, never deploys directly to main',async()=>{
    const name=target==='com'?'production':'preview';
    const src=await readFile(new URL('../.github/workflows/publish-'+name+'.yml',import.meta.url),'utf8');
    assert.match(src,/on:\s+workflow_dispatch:\s+inputs:/);
    assert.doesNotMatch(src,/pull_request|schedule:|default: latest|CLOUDFLARE_LIKES|contents: write|actions: write|pending_deployments|continue-on-error/);
    assert.match(src,/artifact_hash:\s+(?:description:[^\n]+\s+)?required: true/);
    const gate="github.actor_id == '"+owner.mergerId+"' && github.actor == '"+owner.merger+"' && github.triggering_actor == github.actor";
    const [inspect,rest]=src.split('\n  '+job+':\n');
    assert.ok(inspect.includes(gate));assert.doesNotMatch(inspect,/environment:|CLOUDFLARE/);
    const stage=rest.split('\n  production:\n')[0];
    assert.ok(stage.includes(gate));
    assert.match(stage,/needs: inspect/);
    assert.match(stage,/environment:\s+name: content-auto\n/);
    assert.equal(stage.match(/environment:/g).length,1);
    assert.match(stage,/EXPECTED_ATTEMPT: .*needs.inspect.outputs.build_attempt/);
    assert.match(stage,/EXPECTED_HASH: .*needs.inspect.outputs.artifact_hash/);
    assert.match(stage,/EXPECTED_COMMIT: .*needs.inspect.outputs.source_commit/);
    assert.equal(stage.match(/pages deploy /g).length,1);
    assert.match(stage,/--project-name=stefanzhang-com --branch=release-preview /);
    assert.doesNotMatch(stage,/--branch=main|production-project|apiToken:.*LIKES/);
    const steps=target==='com'?['production.mjs stage-preview','apiToken:','pages deploy','verify-preview.mjs','production.mjs record-preview','name: production-preview-proof']:
      ['controller.mjs stage','apiToken:','pages deploy','verify-preview.mjs','receipt.mjs','verify-services.mjs','cn-handoff.mjs','controller.mjs finish'];
    let previous=-1;
    for(const step of steps){
      const at=stage.indexOf(step);
      assert.ok(at>previous,step);previous=at;
    }
    if(target==='cn'){
      assert.match(inspect,/\n      target:\s+description:[^\n]+\s+type: string\s+required: true\s+build_run_id:/);
      assert.ok(inspect.includes('PUBLICATION_TARGET: ${{ inputs.target }}'));
      for(const section of [inspect,stage])assert.ok(section.includes("inputs.target == 'stefanzhang.cn' &&"));
    }
    if(target==='com'){
      assert.match(stage,/inputs.mode == 'stage' \|\| inputs.mode == 'preview'/);
      assert.match(src,/\n  production:\s+needs: \[inspect, preview\]\s+if: inputs.mode == 'stage'\s+runs-on:/);
    }
  });
}

test('stopping automation stops both website maintenance paths before credentials',()=>{
  for(const [target,job] of [['cn','publish'],['com','preview']]){
    for(const change of [{enabled:false},{enabled:'true'},{enabled:undefined},{schema:2}]){
      assert.throws(()=>assertSiteDispatch(target,ctx(target,job),{...owner,...change}),/disabled/);
    }
  }
});

test('obsolete preview requests cannot authorize public CN updates',()=>{
  for(const job of ['inspect','publish']){
    for(const value of [undefined,'','preview','stefanzhang.com','stefanzhang.cn ','STEFANZHANG.CN']){
      assert.throws(()=>assertSiteDispatch('cn',{...ctx('cn',job),PUBLICATION_TARGET:value},owner),/explicit public delivery/);
    }
  }
});

test('no implicit latest or absent, coerced or malformed seal',()=>{
  assert.doesNotThrow(()=>assertSelection('7',hash));
  for(const id of [undefined,'','0','latest','01','-1','1.0','1e3',' 7','9007199254740992',[],['7'],7])
    assert.throws(()=>assertSelection(id,hash));
  for(const value of [undefined,'',hash.slice(1),hash+'1',hash.toUpperCase(),[hash]])
    assert.throws(()=>assertSelection('7',value));
});

test('source baseline, exact controller-selected run, attempt and complete Git tree are mandatory',async()=>{
  const tree={sha:'e'.repeat(40),truncated:false,tree:[{path:'package.json',type:'blob',mode:'100644',sha:'f'.repeat(40)}]};
  const review={baselineCommit:sha,codeTreeSHA256:codeIdentity(tree)};
  const run={head_sha:sha,id:34,run_attempt:2};
  const env={GITHUB_JOB:'publish',EXPECTED_HASH:hash,BUILD_RUN_ID:'34',EXPECTED_ATTEMPT:'2',EXPECTED_COMMIT:sha};
  const api=async endpoint=>{
    if(endpoint==='git/commits/'+sha)return {sha,tree:{sha:tree.sha}};
    assert.equal(endpoint,'git/trees/'+tree.sha+'?recursive=1');return tree;
  };
  await requireReviewedBuild(api,review,run,env);
  await requireReviewedBuild(api,review,run,{...env,GITHUB_JOB:'inspect',EXPECTED_ATTEMPT:'',EXPECTED_COMMIT:''});
  for(const change of [{id:'34'},{run_attempt:'2'},{run_attempt:1},{head_sha:'d'.repeat(40)}])
    await assert.rejects(requireReviewedBuild(api,review,{...run,...change},env));
  for(const change of [{EXPECTED_COMMIT:''},{EXPECTED_ATTEMPT:''},{BUILD_RUN_ID:'35'}])
    await assert.rejects(requireReviewedBuild(api,review,run,{...env,...change}));
  await assert.rejects(requireReviewedBuild(api,{...review,codeTreeSHA256:hash},run,env),/differs/);
  tree.truncated=true;
  await assert.rejects(requireReviewedBuild(api,review,run,env),/Incomplete/);
});

test('automatic website dispatch fails closed on environment, branch or controller CI drift', async()=>{
  const branch={protected:true,commit:{sha},protection:{enabled:true,required_status_checks:{
    enforcement_level:'everyone', checks:[{context:'check',app_id:15368}]
  }}};
  const rule={pattern:'main',allowsForcePushes:false,allowsDeletions:false,
    requiredApprovingReviewCount:0,requiredStatusCheckContexts:['check']};
  const check={name:'check',head_sha:sha,app:{id:15368},status:'completed',conclusion:'success'};
  const policy={controllerRepo:repo,reviewer:owner.merger};
  const env={...ctx('com','preview'),GH_TOKEN:'local-test'};
  const request=async url=>{
    if(url==='https://api.github.com/graphql')return Response.json({data:{repository:{ref:{
      target:{oid:sha},refUpdateRule:rule
    }}}});
    if(url.endsWith('/branches/main'))return Response.json(branch);
    assert.ok(url.includes('/commits/'+sha+'/check-runs?'));
    return Response.json({check_runs:[check]});
  };
  const exercise=(change={},target='com')=>{
    const own=async path=>{
      const name=path.slice('environments/'.length);
      assert.ok(['content-auto','preview','production'].includes(name));
      const rules=[{type:'branch_policy'}];
      if(name!=='content-auto')rules.push({type:'required_reviewers',reviewers:[
        {type:'User',reviewer:{login:owner.merger,type:'User'}}
      ]});
      return {name,can_admins_bypass:false,deployment_branch_policy:{protected_branches:true,
        custom_branch_policies:false},protection_rules:rules,...change[name]};
    };
    return protectSite(target,policy,own,target==='com'?env:{...env,...ctx('cn','publish')},request);
  };
  await exercise();await exercise({},'cn');
  for(const name of ['content-auto','preview','production']){
    for(const change of [{name:'unknown'},{can_admins_bypass:true},{protection_rules:[]},{protection_rules:undefined},
      {deployment_branch_policy:{protected_branches:false,custom_branch_policies:true}}])
      await assert.rejects(exercise({[name]:change}));
  }
  check.conclusion='failure';await assert.rejects(exercise(),/successful trusted check/);
  check.conclusion='success';rule.allowsForcePushes=true;await assert.rejects(exercise(),/trusted check/);
});
