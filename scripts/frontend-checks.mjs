import {isDeepStrictEqual} from 'node:util';
import {SOURCE} from './content-policy.mjs';
import {frontendChange} from './frontend-policy.mjs';

const workflows = [
  [402334813, '.github/workflows/deploy.yml'],
  [404843263, '.github/workflows/build-production.yml'],
];
const positive = value => Number.isSafeInteger(value) && value > 0;
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const success = item => item.status === 'completed' && item.conclusion === 'success';

// Called after assertMergeApproval checks the owner, merge history and UI blobs.
// A merged PR's branch can be gone. Use the immutable head, then bind the PR
// number and first parent to the marker recorded in the latest build attempt.
export async function verifyFrontendLink(api, link) {
  if (!positive(link?.pr) || link.headRepo !== SOURCE || !sha(link.head) || !sha(link.parent))
    throw Error('Invalid frontend PR identity');
  const query = new URLSearchParams({event:'pull_request', head_sha:link.head, per_page:'100'});
  const marker = 'Content PR #' + link.pr + ' base=' + link.parent + ' head=' + link.head;
  for (const [id, path] of workflows) {
    const list = await api('actions/workflows/' + id + '/runs?' + query);
    const runs = list.workflow_runs;
    if (!Array.isArray(runs) || !runs.length || list.total_count !== runs.length ||
        runs.some(run => !positive(run?.run_number)) || new Set(runs.map(run => run.run_number)).size !== runs.length)
      throw Error('Missing or incomplete frontend PR run list: ' + path);
    // Filtering by success here would let an old pass mask a pending or failed rerun.
    const run = runs.reduce((a,b) => a.run_number > b.run_number ? a : b);
    if (!positive(run.id) || !positive(run.run_attempt) || run.workflow_id !== id || run.path !== path ||
        run.event !== 'pull_request' || run.head_sha !== link.head || run.repository?.full_name !== SOURCE ||
        run.head_repository?.full_name !== SOURCE || !success(run))
      throw Error('Latest frontend PR run is untrusted or unsuccessful: ' + path);

    const result = await api('actions/runs/' + run.id + '/attempts/' + run.run_attempt + '/jobs?per_page=100');
    if (!Array.isArray(result.jobs) || result.total_count !== result.jobs.length)
      throw Error('Incomplete frontend PR job list: ' + path);
    const builds = result.jobs.filter(job => job.name === 'build');
    const build = builds[0];
    if (builds.length !== 1 || build.run_id !== run.id || build.run_attempt !== run.run_attempt ||
        build.head_sha !== link.head || !success(build) || !Array.isArray(build.steps) ||
        !build.steps.some(step => step.name === marker && success(step)))
      throw Error('Missing successful frontend PR build for this base and head: ' + path);
  }
}

// Both independently sealed packages must describe exactly the same merges.
// Stop only at an ancestor already checked by this protected controller revision.
// The record proves previous PR checks, never successful site deployment.
export async function verifyFrontendChecks(api, proof, other, prior, controller) {
  if (!Array.isArray(proof?.chain) || !isDeepStrictEqual(proof.chain,other?.chain))
    throw Error('Missing or inconsistent merge evidence');
  const inspected = new Set();
  for (const entry of prior) {
    if (!sha(controller) || entry.environment!=='dual-request' || entry.sha!==controller ||
        entry.ref!==controller || entry.creator?.login!=='github-actions[bot]' ||
        entry.creator.id!==41898282 || entry.creator.type!=='Bot') continue;
    const p = typeof entry.payload==='string' ? JSON.parse(entry.payload) : entry.payload;
    if (sha(p?.sourceCommit) && /^[a-f0-9]{64}$/.test(p.cnHash) && /^[a-f0-9]{64}$/.test(p.comHash))
      inspected.add(p.sourceCommit);
  }
  for (const link of proof.chain) {
    if (link.commit!==proof.sourceCommit && inspected.has(link.commit)) break;
    if (link.files.some(frontendChange)) await verifyFrontendLink(api, link);
  }
}
