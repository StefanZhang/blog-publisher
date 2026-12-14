// Explicit maintenance only. Never infer permission from a timer or a green build.
import {assertAutoContext, SOURCE} from './content-policy.mjs';
import {assertRun} from './policy.mjs';
import {assertSelection} from './site-preview.mjs';

const targetIds={com:404843263,cn:402334813};
const positive=n=>Number.isSafeInteger(n)&&n>0;
const succeeded=r=>r.status==='completed'&&r.conclusion==='success';
const owner=(a,c)=>a?.id===c.mergerId&&a?.login===c.merger&&a.type==='User';

export function reviewedPair(env,config,main){
  if(!env.REVIEWED_PAIR)return null;
  assertAutoContext(env);
  if(config.schema!==1||config.enabled!==true||config.comVerificationBase!=='https://stefanzhang.com'||
    config.merger!=='StefanZhang'||config.mergerId!==10293941||config.chapterMigrationCommit||
    env.GITHUB_EVENT_NAME!=='workflow_dispatch'||env.SOURCE_EVENT||env.GITHUB_ACTOR!==config.merger||
    env.GITHUB_ACTOR_ID!==String(config.mergerId)||env.GITHUB_TRIGGERING_ACTOR!==config.merger||
    !/^[1-9]\d*$/.test(env.GITHUB_RUN_ATTEMPT||'')||!positive(Number(env.GITHUB_RUN_ID)))
    throw Error('Maintenance requires an explicit owner dispatch on protected main');
  const [commit,com,cn,...extra]=env.REVIEWED_PAIR.split('/');
  if(extra.length||!/^[a-f0-9]{40}$/.test(commit)||commit!==config.baselineCommit||commit!==main)
    throw Error('Only the exact reviewed maintenance commit can be requested');
  function select(input){
    const [id,attempt,hash,...extra]=(input||'').split(':');
    assertSelection(id,hash);
    if(extra.length||!/^[1-9]\d*$/.test(attempt)||!positive(Number(attempt)))throw Error('Invalid build attempt');
    return {id:Number(id),attempt:Number(attempt),hash};
  }
  const pair={com:select(com),cn:select(cn)};
  if(pair.com.id===pair.cn.id)throw Error('Two different target builds are required');
  return pair;
}

// Check the latest attempt of both ordinary main checks AND each explicitly
// selected archive. Do not filter by success or fall back to a previous run.
export async function reviewedRuns(api,policies,config,pair){
  const sha=config.baselineCommit;
  const {workflow_runs:all,total_count}=await api('actions/runs?branch=main&head_sha='+sha+'&per_page=100');
  if(!Array.isArray(all)||all.length!==total_count||all.length>=100)
    throw Error('Incomplete maintenance build history');
  async function check(key,event){
    const policy=policies[key],selection=pair[key];
    const matches=all.filter(r=>r.workflow_id===targetIds[key]&&r.event===event);
    if(!matches.length||matches.some(r=>!positive(r.run_number))||
       new Set(matches.map(r=>r.run_number)).size!==matches.length)throw Error('Missing or ambiguous target CI');
    const run=matches.sort((a,b)=>b.run_number-a.run_number)[0];
    assertRun(run,sha,policy);
    if(run.repository?.full_name!==SOURCE||run.head_repository?.full_name!==SOURCE||
       !positive(run.id)||!positive(run.run_attempt)||!owner(run.actor,config)||!owner(run.triggering_actor,config)||
       (event==='workflow_dispatch'&&(run.id!==selection.id||run.run_attempt!==selection.attempt)))
      throw Error('Unexpected source owner, target or attempt');
    const {jobs,total_count}=await api('actions/runs/'+run.id+'/attempts/'+run.run_attempt+'/jobs?per_page=100');
    if(!Array.isArray(jobs)||jobs.length!==total_count||jobs.length>=100)
      throw Error('Incomplete maintenance job history');
    for(const name of event==='push'?['build']:['build','archive']){
      const candidates=jobs.filter(job=>job.name===name);
      const job=candidates[0];
      if(candidates.length!==1||!succeeded(job)||job.head_sha!==sha||job.run_id!==run.id||job.run_attempt!==run.run_attempt)
        throw Error('Missing current successful '+name+' for '+key);
    }
    return run;
  }
  const [com,cn]=await Promise.all([check('com','workflow_dispatch'),check('cn','workflow_dispatch'),
    check('com','push'),check('cn','push')]);
  if((await api('branches/main')).commit.sha!==sha)throw Error('Source changed while verifying maintenance pair');
  return {com,cn};
}
