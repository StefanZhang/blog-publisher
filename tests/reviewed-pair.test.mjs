import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {reviewedPair, reviewedRuns} from '../scripts/reviewed-pair.mjs';
import {AUTO_WORKFLOW,SOURCE} from '../scripts/content-policy.mjs';
const read=name=>readFile(new URL('../'+name,import.meta.url),'utf8');
const policies={com:JSON.parse(await read('policy.production.json')),cn:JSON.parse(await read('policy.json'))};
const config={...JSON.parse(await read('content-policy.json')),enabled:true,comVerificationBase:'https://stefanzhang.com'};
const main=config.baselineCommit;
const actor={login:config.merger,id:config.mergerId,type:'User'};
const com='a'.repeat(64),cn='b'.repeat(64);
const env={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'StefanZhang/blog-publisher',
 GITHUB_REF:'refs/heads/main',GITHUB_WORKFLOW_REF:AUTO_WORKFLOW,GITHUB_EVENT_NAME:'workflow_dispatch',
 GITHUB_ACTOR:actor.login,GITHUB_ACTOR_ID:String(actor.id),GITHUB_TRIGGERING_ACTOR:actor.login,
 GITHUB_JOB:'inspect',GITHUB_SHA:'c'.repeat(40),GITHUB_RUN_ATTEMPT:'1',GITHUB_RUN_ID:'18',
 REVIEWED_PAIR:main+'/101:2:'+com+'/102:1:'+cn};
const pair={com:{id:101,attempt:2,hash:com},cn:{id:102,attempt:1,hash:cn}};

test('only exact reviewed paired owner dispatch, independently enforced at inspect and publish',()=>{
 assert.equal(reviewedPair({...env,REVIEWED_PAIR:''},config,main),null);
 for(const job of ['inspect','publish']){
  const select=(p={},cfg={},sha=main)=>reviewedPair({...env,GITHUB_JOB:job,...p},{...config,...cfg},sha);
  assert.deepEqual(select(),pair);
  for(const bad of [{SOURCE_EVENT:main},{GITHUB_EVENT_NAME:'schedule'},{GITHUB_ACTOR:'X'},
      {GITHUB_ACTOR_ID:'1'},{GITHUB_TRIGGERING_ACTOR:'X'},{GITHUB_REF:'refs/pull/9/merge'},
      {GITHUB_JOB:'readiness'},{GITHUB_RUN_ATTEMPT:'0'},{GITHUB_WORKFLOW_REF:'another'}])
    assert.throws(()=>select(bad));
  for(const cfg of [{schema:2},{enabled:false},{comVerificationBase:'https://example.com'},
       {chapterMigrationCommit:main},{baselineCommit:'f'.repeat(40)}])assert.throws(()=>select({},cfg));
  assert.throws(()=>select({}, {}, 'f'.repeat(40)));
  const p=env.REVIEWED_PAIR;
  for(const bad of [' ',p+'/',p.slice(0,-1),p.replace(com,com.toUpperCase()),p.replace('102','101'),
      p.replace('101:2:','101:0:'),p.replace('102:1:','102:01:'),p.replace('101:2:','latest:2:'),
      p.replace('101:2:','1:2:3:'),p.replace('102:1:','102:999999999999999999:')])
    assert.throws(()=>select({REVIEWED_PAIR:bad}));
 }
});

function fixture(){
 const state={main,count:4,jobs:{}};
 state.runs=[101,102,99,100].map(id=>{
   const com=id%2===1;
   const run={actor,triggering_actor:actor,id,run_number:id,run_attempt:id===101?2:1,
     workflow_id:com?404843263:402334813,path:policies[com?'com':'cn'].sourceWorkflow,
     event:id>100?'workflow_dispatch':'push',head_branch:'main',head_sha:main,head_repository:{full_name:SOURCE},
     repository:{full_name:SOURCE},status:'completed',conclusion:'success'};
   state.jobs[id]={total_count:2,jobs:['build','archive'].map(name=>({name,run_id:id,
     run_attempt:run.run_attempt,head_sha:main,status:'completed',conclusion:name==='archive'&&id<=100?'skipped':'success'}))};
   return run;
 });
 const api=async endpoint=>{
   if(endpoint==='branches/main')return {commit:{sha:state.main}};
   if(endpoint==='actions/runs?branch=main&head_sha='+main+'&per_page=100')return {workflow_runs:state.runs,total_count:state.count};
   const match=/^actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs\?per_page=100$/.exec(endpoint);
   assert.ok(match);
   return state.jobs[match[1]];
 };
 return {state,run:()=>reviewedRuns(api,policies,config,pair)};
}
test('both push checks and both exact archive jobs, independent of listing order',async()=>{
 const {state,run}=fixture();state.runs.reverse();
 const out=await run();assert.equal(out.com.id,101);assert.equal(out.cn.id,102);
 for(const id of [101,102,99,100]){
  for(const bad of [{status:'in_progress'},{conclusion:'failure'},{head_branch:'dev'}, {head_sha:'f'.repeat(40)},
    {repository:{full_name:'foreign'}},{actor:{...actor,id:88}},{triggering_actor:{...actor,login:'Other'}},{run_attempt:3}]){
    const t=fixture();Object.assign(t.state.runs.find(r=>r.id===id),bad);
    await assert.rejects(t.run());
  }
  for(const job of id>100?[0,1]:[0]){
   for(const bad of [{run_id:999},{head_sha:'f'.repeat(40)},{conclusion:'skipped'},{run_attempt:5},{status:'queued'}]){
    const t=fixture();Object.assign(t.state.jobs[id].jobs[job],bad);await assert.rejects(t.run());
   }
  }
 }
});
test('no success-filter fallback, truncated jobs, missing target or moving main',async()=>{
 for(const change of [s=>{s.main='f'.repeat(40);},s=>s.count++,s=>s.jobs[99].total_count++,
   s=>{s.runs.shift();s.count--;},s=>{s.jobs[102].jobs.push(s.jobs[102].jobs[1]);s.jobs[102].total_count++;},
   s=>{s.runs.push({...s.runs[0],id:103,run_number:103,conclusion:'failure'});s.count++;},
   s=>{s.runs.push({...s.runs[0],id:104,run_number:104});s.count++;}]){
   const {run,state}=fixture();change(state);await assert.rejects(run());
 }
});
test('maintenance uses protected owner dispatch without Worker secrets, stale override or changed environment',async()=>{
 const y=await read('.github/workflows/publish-content.yml');
 assert.equal(y.match(/REVIEWED_PAIR: \$\{\{ inputs.reviewed_pair \}\}/g)?.length,2);
 assert.equal(y.match(/github.actor_id == '10293941' && github.triggering_actor == github.actor/g)?.length,2);
 const publish=y.split('\n  publish:\n')[1].split('\n  readiness:\n')[0];
 assert.match(publish,/needs: inspect/);assert.match(publish,/environment: content-auto/);
 assert.match(publish,/CLOUDFLARE_LIKES_API_TOKEN: \$\{\{ !inputs.reviewed_pair && secrets.CLOUDFLARE_LIKES_API_TOKEN \|\| '' \}\}/);
 assert.doesNotMatch(y,/pull_request_target|contents: write|actions: write|environments: write/);
 const p=await read('scripts/content-publish.mjs');
 assert.match(p,/!chapterMigration&&!maintenance/);
 assert.match(p,/protectEnvironments\('com'/);
 assert.match(p,/record\.artifactHash!==maintenance\[target\]\.hash/);
 assert.match(p,/if\(maintenance&&env\.CLOUDFLARE_LIKES_API_TOKEN\)throw/);
 assert.match(p,/await verifyReadiness\(ids\);[\s\S]*?return;\s+}\s+const likesPolicy/);
 const promotion=p.slice(p.indexOf('comProduction:async'),p.indexOf('cnHandoff:async'));
 let offset=-1;
 for(const gate of ['assertServicesReceipt','assertRemoteCoverage(fixed','assertRemoteCoverage(alias','checkSeal(release)',
  'requireCurrentBase(packages.cn.record)',"upload('com','main')",'verifiedDelivery(','x-robots-tag']){
   const i=promotion.indexOf(gate);assert.ok(i>offset,gate);offset=i;
 }
});
