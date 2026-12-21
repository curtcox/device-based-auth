import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// The release gate (done/architecture_hygiene.md B6): production deploys only after the checks
// CI's verify job runs before anything else, so a check added to one workflow reaches the other.
const runs = file => [...readFileSync(file, 'utf8').matchAll(/^\s*- run: (.+)$/gm)].map(m => m[1].trim());
const GATE = /^npm (?:test|run (?:lint|check:[\w-]+))$/;

it('deploys only after the same checks CI gates on', () => {
  const ci = runs('.github/workflows/ci.yml');
  const deploy = runs('.github/workflows/deploy.yml');
  // CI's gate: the checks run straight after npm ci, before the slower suites.
  const ciGate = ci.slice(ci.indexOf('npm ci') + 1).filter((step, i, all) => all.slice(0, i + 1).every(s => GATE.test(s)));
  expect(ciGate).toEqual(expect.arrayContaining(['npm run lint', 'npm test', 'npm run check:file-sizes']));
  const beforeDeploy = deploy.slice(0, deploy.findIndex(step => step.startsWith('npx wrangler deploy')));
  expect(beforeDeploy.filter(step => GATE.test(step))).toEqual(ciGate);
});
