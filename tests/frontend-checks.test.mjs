import {test} from 'node:test';
import assert from 'node:assert/strict';
import {verifyFrontendChecks, verifyFrontendLink} from '../scripts/frontend-checks.mjs';

const repo = 'StefanZhang/stefans_blog';
const link = {
  pr: 17, headRepo: repo, head: 'a'.repeat(40), parent: 'b'.repeat(40),
  files: [{filename:'src/styles/blog.css', status:'modified', sha:'c'.repeat(40)}],
};
const article = {files:[{filename:'src/content/posts/1.md', status:'modified'}]};
const success = {status:'completed', conclusion:'success'};
const marker = 'Content PR #17 base=' + link.parent + ' head=' + link.head;
function fixture() {
  const calls = [], runs = {}, attempts = {};
  for (const [id, file, runId] of [[402334813,'deploy.yml',10],[404843263,'build-production.yml',20]]) {
    const run = {...success, id:runId, workflow_id:id, path:'.github/workflows/' + file,
      event:'pull_request', run_number:4, run_attempt:2, head_sha:link.head,
      repository:{full_name:repo}, head_repository:{full_name:repo}};
    runs[id] = {total_count:2, workflow_runs:[{...run, id:runId-1, run_number:3}, run]};
    attempts[runId] = {total_count:1, jobs:[{...success, name:'build', run_id:runId,
      run_attempt:2, head_sha:link.head, steps:[{...success, name:marker}]}]};
  }
  async function api(route, ...args) {
    calls.push(route);
    assert.deepEqual(args, []);
    const id = route.split('/')[2];
    if (route.startsWith('actions/workflows/')) {
      assert.equal(route,'actions/workflows/' + id + '/runs?event=pull_request&head_sha=' + link.head + '&per_page=100');
      return runs[id];
    }
    assert.equal(route, 'actions/runs/' + id + '/attempts/2/jobs?per_page=100');
    return attempts[id];
  }
  return {api, calls, cn:runs[402334813], com:runs[404843263], jobs:attempts[20]};
}

test('both PR workflows must pass for the head even after deleting the branch', async () => {
  const {api,calls} = fixture();
  const proof={chain:[{...link, files:[...article.files, ...link.files]}, article]};
  await verifyFrontendChecks(api,proof,structuredClone(proof),[]);
  assert.equal(calls.length,4);
});
test('empty readiness and ordinary content require no extra PR lookup', async () => {
  const {api,calls} = fixture();
  for (const chain of [[],[article]]) await verifyFrontendChecks(api,{chain},{chain},[]);
  assert.equal(calls.length,0);
  await assert.rejects(verifyFrontendChecks(api,{}),/evidence/);
  for (const bad of [{pr:0},{headRepo:'other/repo'},{head:'main'},{parent:'short'}])
    await assert.rejects(verifyFrontendLink(api,{...link,...bad}),/identity/);
  assert.equal(calls.length,0);
});
test('missing, partial or ambiguous workflow history fails closed', async () => {
  for (const patch of [{total_count:0,workflow_runs:[]},{total_count:3},{workflow_runs:null}]) {
    const {api,cn} = fixture();
    Object.assign(cn,patch);
    await assert.rejects(verifyFrontendLink(api,link),/run list/);
  }
  const {api,com} = fixture();
  com.workflow_runs[0].run_number=4;
  await assert.rejects(verifyFrontendLink(api,link),/run list/);
});
test('a successful older run cannot mask a newer failure or identity mismatch', async () => {
  for (const patch of [{id:0},{workflow_id:402334813},{run_attempt:0},{path:'other.yml'},
    {event:'push'},{head_sha:link.parent},{head_repository:{full_name:'fork/source'}},
    {repository:null},{status:'in_progress'},{conclusion:'failure'}]) {
    const {api,com} = fixture();
    Object.assign(com.workflow_runs[1],patch);
    await assert.rejects(verifyFrontendLink(api,link),/Latest frontend/);
  }
});
test('require one exact build and a successful PR, base and head marker on the same attempt', async () => {
  for (const patch of [{run_id:19},{run_attempt:1},{head_sha:link.parent},{conclusion:'skipped'},
    {name:'other'},{steps:[]},{steps:[{...success,name:marker,conclusion:'skipped'}]},
    ...[marker.replace('#17','#18'),marker.replace(link.parent,link.head),marker.replace(link.head,link.parent)]
      .map(name=>({steps:[{...success,name}]}))]) {
    const {api,jobs} = fixture();
    Object.assign(jobs.jobs[0],patch);
    await assert.rejects(verifyFrontendLink(api,link),/successful frontend PR build/);
  }
  const {api,jobs} = fixture();
  jobs.total_count=2;
  await assert.rejects(verifyFrontendLink(api,link),/job list/);
  jobs.jobs.push({...jobs.jobs[0]});
  await assert.rejects(verifyFrontendLink(api,link),/successful frontend PR build/);
});

test('later posts cannot hide failed UI checks, skip only a previously inspected ancestor',async()=>{
 const commit='d'.repeat(40), parent='e'.repeat(40), controller='f'.repeat(40);
 const proof={sourceCommit:commit,chain:[{...article,commit},{...link,commit:parent}]};
 const receipt={environment:'dual-request',sha:controller,ref:controller,
   creator:{login:'github-actions[bot]',id:41898282,type:'Bot'},
   payload:{sourceCommit:parent,comHash:'1'.repeat(64),cnHash:'2'.repeat(64)}};
 const {api,calls,cn}=fixture();
 cn.workflow_runs[1].conclusion='failure';
 const verify=(prior,other=proof)=>verifyFrontendChecks(api,proof,other,prior,controller);
 await verify([receipt]);assert.equal(calls.length,0);
 for(const prior of [[],[{...receipt,sha:commit}],[{...receipt,creator:{id:1}}],[{...receipt,environment:'preview'}]])
   await assert.rejects(verify(prior),/unsuccessful/);
 await assert.rejects(verify([receipt],{chain:[article]}),/inconsistent/);
 const current={sourceCommit:parent,chain:[{...link,commit:parent}]};
 await assert.rejects(verifyFrontendChecks(api,current,current,[receipt],controller),/unsuccessful/);
});
