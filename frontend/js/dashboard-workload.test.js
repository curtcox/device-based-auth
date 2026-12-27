// @vitest-environment jsdom
// The Workload trust page and the sign-in issuers on the Account page (^missing-pages), against the real Worker.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appears, closePage, named, press, shown, type } from '../../test-utils/page.js';
import { call, setFunds, testEnv } from '../../test-utils/env.js';
import { openDashboard } from '../../test-utils/local-page.js';

let env;
beforeEach(async () => { env = await testEnv(); await setFunds(env, 'ann', 5_000_000); });
afterEach(closePage);

async function open(hash, appearing) {
  const page = await openDashboard(env, 'ann', hash);
  await appears(appearing);
  return page;
}
const follow = async page => { window.dispatchEvent(new Event('hashchange')); await page; };
const policies = async () => (await call(env, 'GET', '/api/v1/workload/trust-policies', { auth: 'ann' })).body.items;

it('adds a GitHub policy, shows how to use it, and removes it', async () => {
  const page = await open('#workload', '#trust-policy-form');
  expect(shown('#trust-policies').textContent).toContain('No trust policies');
  expect([...document.querySelectorAll('input[name="aud"]')].map(i => i.value)).not.toContain('devicebasedauth.org');
  type('input[name="name"]', 'Publish from main');
  type('input[name="repository_id"]', '712345678');
  type('input[name="repository_owner_id"]', '1234567');
  type('textarea[name="ref"]', 'refs/heads/main\nrefs/tags/v*');
  type('input[name="workflow_ref"]', '.github/workflows/release.yml');
  press(named('Add trust policy'));
  await vi.waitFor(() => expect(page.address.hash).toMatch(/^#workload\/wtp_/));
  const [policy] = await policies();
  expect(policy).toMatchObject({
    kind: 'github', name: 'Publish from main', aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], token_lifetime_s: 900, bearer_allowed: false,
    match: { repository_id: '712345678', repository_owner_id: '1234567', ref: ['refs/heads/main', 'refs/tags/v*'], workflow_ref: '.github/workflows/release.yml' }
  });
  expect(policy.match).not.toHaveProperty('environment');
  await follow(appears('#policy-details'));
  expect(shown('#policy-details').textContent).toContain('712345678');
  expect(shown('#view pre').textContent).toContain(`policy: ${policy.id}`);
  press(named('Remove policy'));
  press(await vi.waitFor(() => named('Yes, remove policy')));
  await vi.waitFor(async () => expect(await policies()).toEqual([]));
});

it('sends only the chosen source’s conditions, and offers only what this server trusts', async () => {
  env.PROVIDER_FLAGS = JSON.stringify({ entra_workloads: false });
  await open('#workload', '#trust-policy-form');
  const select = shown('select[name="source"]');
  expect([...select.options].map(o => o.value)).toEqual(['github', 'google', 'google_agent']);
  select.value = 'google';
  select.dispatchEvent(new Event('change'));
  expect(shown('fieldset[data-source="github"]').disabled).toBe(true);
  type('input[name="name"]', 'Cloud Run');
  type('input[name="service_account_id"]', '104839485739485739485');
  type('textarea[name="grants"]', '[{"actions":[]}]');
  press(named('Add trust policy'));
  await vi.waitFor(() => expect(shown('#policy-result').textContent).toContain('The grants are not valid'));
  await vi.waitFor(() => expect(named('Add trust policy').disabled).toBe(false));
  type('textarea[name="grants"]', '[{"actions":["hashbin:content:write"]}]');
  shown('input[name="bearer_allowed"]').checked = true;
  press(named('Add trust policy'));
  await vi.waitFor(async () => expect(await policies()).toMatchObject([{ kind: 'google', match: { service_account_id: '104839485739485739485' }, bearer_allowed: true }]));
});

it('shows a refusal beside the form', async () => {
  await open('#workload', '#trust-policy-form');
  type('input[name="name"]', 'By name');
  type('input[name="repository_id"]', 'acme/site');
  type('input[name="repository_owner_id"]', '1');
  press(named('Add trust policy'));
  await vi.waitFor(() => expect(shown('#policy-result').textContent).toContain('must be the numeric ids'));
});

it('trusts a sign-in issuer on the Account page, where its notice points, and stops', async () => {
  await open('#identities', '#issuer-form');
  type('input[name="issuer"]', 'https://identity.anthropic.com/issuers/acme');
  press(named('Trust issuer'));
  await vi.waitFor(() => expect(shown('#flash').textContent).toContain('https://identity.anthropic.com/issuers/acme is trusted'));
  expect(shown('#sign-in-issuers table').textContent).toContain('Claude');
  press(named('Stop trusting'));
  press(await vi.waitFor(() => named('Yes, stop trusting')));
  await vi.waitFor(() => expect(shown('#sign-in-issuers').textContent).toContain('No sign-in issuers.'));
});
