import {test} from 'node:test';
import assert from 'node:assert/strict';
import {eventMatches,pushPair} from '../scripts/content-publish.mjs';

const sha='a'.repeat(40), next='b'.repeat(40);
const event={GITHUB_EVENT_NAME:'workflow_dispatch',SOURCE_EVENT:sha};
const policies={};
for (const [target,file] of [['cn','deploy.yml'],['com','build-production.yml']])
  policies[target]={sourceRepo:'StefanZhang/stefans_blog',branch:'main',sourceWorkflow:'.github/workflows/'+file};

function fixture() {
  const state={main:sha,waiting:true,attempt:2,sleeps:0};
  async function api(route){
    if(route==='branches/main')return {commit:{sha:state.main}};
    if(route.startsWith('actions/workflows/')){
      assert.ok(route.includes('branch=main&event=push&head_sha='+sha));
      const cn=route.includes('/deploy.yml/');
      const policy=cn?policies.cn:policies.com;
      const latest={id:cn?11:22,run_number:5,head_sha:sha,head_branch:'main',event:'push',
        path:policy.sourceWorkflow,head_repository:{full_name:policy.sourceRepo},run_attempt:2,
        status:cn&&state.waiting?'in_progress':'completed',conclusion:cn&&state.failure?'failure':'success'};
      if(cn&&state.missing)return {total_count:0,workflow_runs:[]};
      return {total_count:2,workflow_runs:[{...latest,id:1,run_number:4,status:'completed',conclusion:'success'},latest]};
    }
    assert.match(route,/^actions\/runs\/(11|22)\/attempts\/2\/jobs\?/);
    return {total_count:1,jobs:[{name:'archive',run_attempt:state.attempt,head_sha:sha,
      run_id:Number(route.split('/')[2]),status:'completed',conclusion:state.skipped?'skipped':'success'}]};
  }
  return {state,read:(wait=true,options={})=>pushPair(api,policies,sha,wait,{sleep:async()=>{
    state.sleeps++;state.waiting=false;state.missing=false;
  },...options})};
}

test('a wake-up is never a retry, nor permission to publish a different revision',()=>{
  assert.equal(eventMatches(event,sha),true);
  assert.equal(eventMatches(event,next),false);
  for (const override of [{SOURCE_EVENT:'main'},{GITHUB_EVENT_NAME:'schedule'},{RETRY:'true'}])
    assert.throws(()=>eventMatches({...event,...override},sha));
});
test('inspection waits for the archive pair but promotion rechecks immediately',async()=>{
  const {state,read}=fixture();
  assert.equal(await read(false),null);
  assert.equal(state.sleeps,0);
  state.missing=true;
  const pair=await read();
  assert.deepEqual([pair.cn.id,pair.com.id,state.sleeps],[11,22,1]);
});
test('stale events, failed or skipped archives and wrong attempts cannot use earlier success',async()=>{
  const {state,read}=fixture();
  state.waiting=false;state.main=next;
  assert.equal(await read(),null);
  state.main=sha;state.failure=true;
  await assert.rejects(read(),/successful/);
  state.failure=false;state.skipped=true;
  await assert.rejects(read(),/archive/);
  state.skipped=false;state.attempt=1;
  await assert.rejects(read(),/archive/);
});
test('a missing pair has a bounded wait and does not become a green publication',async()=>{
  let time=0;
  await assert.rejects(fixture().read(true,{now:()=>time+=51*60_000}),/Timed out/);
});
