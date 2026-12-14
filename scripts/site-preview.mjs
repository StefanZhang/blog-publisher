import fs from 'node:fs/promises';
import {assertAutoEnvironment, codeIdentity, readSourceTree} from './content-policy.mjs';
import {assertProtection} from './policy.mjs';
import {readProtection, verifyControllerChecks} from './protection.mjs';

const repo = 'StefanZhang/blog-publisher';
const flows = {
  com: ['publish-production.yml', ['inspect', 'preview', 'production', 'verify-domain']],
  cn: ['publish-preview.yml', ['inspect', 'publish']],
};
const positive = value => ['string','number'].includes(typeof value) &&
  /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value));

// These dispatches are maintenance requests. They do not use the daily PR path.
// A re-run must have the same owner as the initial dispatch.
export function assertSiteDispatch(target, env, owner) {
  const [file, jobs] = flows[target];
  if (owner.schema !== 1 || owner.enabled !== true)
    throw Error('Website preview automation is disabled or the policy is unsupported');
  if (target === 'cn' && env.PUBLICATION_TARGET !== 'stefanzhang.cn')
    throw Error('An explicit public delivery target of stefanzhang.cn is required');
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
      env.GITHUB_REPOSITORY !== repo || env.GITHUB_REF !== 'refs/heads/main' ||
      env.GITHUB_WORKFLOW_REF !== repo + '/.github/workflows/' + file + '@refs/heads/main' ||
      !jobs.includes(env.GITHUB_JOB) || !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA || '') ||
      !positive(env.GITHUB_RUN_ID) || !positive(env.GITHUB_RUN_ATTEMPT) ||
      !owner.merger || !positive(owner.mergerId) || env.GITHUB_ACTOR !== owner.merger ||
      env.GITHUB_ACTOR_ID !== String(owner.mergerId) || env.GITHUB_TRIGGERING_ACTOR !== owner.merger)
    throw Error('Website maintenance requires the owner account on the exact main workflow');
}

export function assertSelection(id, hash) {
  if (typeof id !== 'string' || !positive(id) || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash))
    throw Error('Specify the exact current-main build ID and sealed SHA-256. No latest selection.');
}

export async function protectSite(target, policy, own, env = process.env, request = fetch) {
  const review = JSON.parse(await fs.readFile(new URL('../content-policy.json', import.meta.url)));
  assertSiteDispatch(target, env, review);
  await protectEnvironments(target, policy, review, own, env, request);
  return review;
}

export async function protectEnvironments(target, policy, review, own, env, request = fetch) {
  if (policy.controllerRepo !== repo || policy.reviewer !== review.merger)
    throw Error('Wrong maintenance owner or controller');
  const branch = await readProtection(env.GH_TOKEN, repo, request);
  const auto = await own('environments/content-auto');
  assertAutoEnvironment(branch, auto, env.GITHUB_SHA);
  if (auto.protection_rules?.length !== 1 || auto.protection_rules[0].type !== 'branch_policy')
    throw Error('Incomplete automatic environment protection');
  // Check the existing reviewer boundaries too. These checks never approve a job.
  for (const name of target === 'com' ? ['preview','production'] : ['preview']) {
    const guarded = await own('environments/' + name);
    if (guarded.name !== name) throw Error('Unexpected protected environment');
    assertProtection(branch, guarded, policy, env.GITHUB_SHA);
  }
  await verifyControllerChecks(env.GH_TOKEN, repo, env.GITHUB_SHA, request);
}

// Only a baseline already reviewed in this repository may use the maintenance
// upload path. Daily content/UI changes use publish-content and its own checks.
export async function requireReviewedBuild(api, review, run, env = process.env) {
  assertSelection(env.BUILD_RUN_ID, env.EXPECTED_HASH);
  if (!Number.isSafeInteger(run?.id) || String(run.id) !== env.BUILD_RUN_ID ||
      !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1 ||
      !/^[a-f0-9]{40}$/.test(review.baselineCommit || '') || run.head_sha !== review.baselineCommit ||
      (env.GITHUB_JOB !== 'inspect' &&
       (env.EXPECTED_COMMIT !== run.head_sha || env.EXPECTED_ATTEMPT !== String(run.run_attempt))))
    throw Error('Maintenance requires the reviewed source baseline and exact inspected attempt');
  if (codeIdentity(await readSourceTree(api, run.head_sha)) !== review.codeTreeSHA256)
    throw Error('Maintenance source tree differs from the reviewed baseline');
}
