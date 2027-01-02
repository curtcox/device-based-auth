import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// The release gate (done/architecture_hygiene.md B6): a push to main is deployed by CI's last job,
// once the jobs that test the service pass. A deploy run by hand does not wait for CI, so it runs
// the quick checks itself, and a check added to one workflow has to reach the other.
const CI = readFileSync('.github/workflows/ci.yml', 'utf8');
const DEPLOY = readFileSync('.github/workflows/deploy.yml', 'utf8');
const runs = text => [...text.matchAll(/^\s*- run: (.+)$/gm)].map(m => m[1].trim());
const GATE = /^npm (?:test|run (?:lint|check:[\w-]+))$/;

// Jobs about published packages, client plugins, cloud sessions and the iOS sample: nothing the Worker serves.
const NOT_HOLDING_A_DEPLOY = ['releases', 'node-22', 'cloud-setup', 'plugin-hosts', 'ios-sample'];

it('deploys a push only after every CI job that tests the service', () => {
  const jobs = [...CI.slice(CI.indexOf('\njobs:\n')).matchAll(/^ {2}([\w-]+):$/gm)].map(m => m[1]);
  const deploy = CI.slice(CI.indexOf('\n  deploy:\n'));
  const needs = deploy.match(/^ {4}needs: \[(.+)\]$/m)[1].split(', ');
  expect([...needs, ...NOT_HOLDING_A_DEPLOY, 'deploy'].sort()).toEqual(jobs.sort());
  expect(deploy).toContain("if: github.event_name == 'push' && github.ref == 'refs/heads/main'\n    uses: ./.github/workflows/deploy.yml");
  // Nothing else deploys on a push.
  expect(DEPLOY.slice(DEPLOY.indexOf('\non:\n'), DEPLOY.indexOf('\njobs:\n'))).toBe('\non:\n  workflow_dispatch:\n  workflow_call:');
});

it('runs the quick checks itself when deployed by hand', () => {
  const ci = runs(CI);
  // CI's gate: the checks run straight after npm ci, before the slower suites.
  const ciGate = ci.slice(ci.indexOf('npm ci') + 1).filter((step, i, all) => all.slice(0, i + 1).every(s => GATE.test(s)));
  expect(ciGate).toEqual(expect.arrayContaining(['npm run lint', 'npm test', 'npm run check:file-sizes']));
  const beforeDeploy = DEPLOY.slice(0, DEPLOY.indexOf('- run: npx wrangler deploy'));
  expect(runs(beforeDeploy).filter(step => GATE.test(step))).toEqual(ciGate);
});

it('gives production\'s secrets only to the steps that check, deploy and push them', () => {
  const [job, ...steps] = DEPLOY.slice(DEPLOY.indexOf('\njobs:\n')).split(/^ {6}- /m);
  expect(job).not.toContain('secrets.');
  const holding = steps.filter(step => /secrets\.|\*production/.test(step)).map(step => step.match(/^\s*run: (?:node|npx) (\S+(?: deploy)?)/m)?.[1]);
  expect(holding).toEqual(['scripts/check-deployment-secrets.mjs', 'wrangler deploy', 'scripts/push-worker-secrets.mjs', 'wrangler deploy']);
});
