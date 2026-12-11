import {assertRun} from './policy.mjs';

// Ordinary push/PR checks can succeed without uploading a release candidate.
// Use successful archive jobs to identify candidates; downloadArchive still
// verifies the private Release, tag, exact attempt, hashes and sealed contents.
export async function latestArchivedRun(api, policy, main) {
  const file = encodeURIComponent(policy.sourceWorkflow.split('/').at(-1));
  const response = await api('actions/workflows/' + file + '/runs?branch=main&status=success&per_page=30');
  if (!Array.isArray(response.workflow_runs)) throw Error('Invalid workflow run listing');
  for (const run of response.workflow_runs) {
    if (run.head_sha !== main || !['push', 'workflow_dispatch'].includes(run.event)) continue;
    assertRun(run, main, policy);
    if (!Number.isSafeInteger(run.id) || run.id < 1) throw Error('Invalid candidate run ID');
    const result = await api('actions/runs/' + run.id + '/jobs?filter=latest&per_page=100');
    if (!Array.isArray(result.jobs) || result.total_count !== result.jobs.length || result.jobs.length >= 100) throw Error('Incomplete candidate job listing');
    const archives = result.jobs.filter(job => job.name === 'archive');
    if (archives.length > 1) throw Error('Ambiguous candidate archive job');
    if (archives.length === 1 && archives[0].status === 'completed' && archives[0].conclusion === 'success') return run;
  }
  return null;
}

// An event is a wake-up, never authorization. Never search past a newer failure
// or accept a manually dispatched archive for the automatic content path.
export async function mergedRun(api, policy, sha) {
  const file = encodeURIComponent(policy.sourceWorkflow.split('/').at(-1));
  const list = await api('actions/workflows/'+file+'/runs?branch=main&event=push&head_sha='+sha+'&per_page=100');
  const runs = list.workflow_runs;
  if (!Array.isArray(runs) || list.total_count !== runs.length ||
      runs.some(r => !Number.isSafeInteger(r.run_number) || r.run_number<1)) throw Error('Incomplete push build list');
  if (!runs.length) return null;
  const run = runs.sort((a,b)=>b.run_number-a.run_number)[0];
  if (run.status !== 'completed') return null;
  if (run.event !== 'push' || !Number.isSafeInteger(run.id) || run.id<1 ||
      !Number.isSafeInteger(run.run_attempt) || run.run_attempt<1) throw Error('Invalid push identity');
  assertRun(run,sha,policy);
  const jobs = await api('actions/runs/'+run.id+'/attempts/'+run.run_attempt+'/jobs?per_page=100');
  if (!Array.isArray(jobs.jobs) || jobs.total_count!==jobs.jobs.length) throw Error('Incomplete push job list');
  const archives = jobs.jobs.filter(job=>job.name==='archive');
  const job = archives[0];
  if (archives.length!==1 || job.run_id!==run.id || job.run_attempt!==run.run_attempt ||
      job.head_sha!==sha || job.status!=='completed' || job.conclusion!=='success')
    throw Error('Missing successful archive for latest push attempt');
  return run;
}
