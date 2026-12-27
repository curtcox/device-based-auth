// @vitest-environment jsdom
// The Provider links page (^provider-links-real): it offers only the vendors this server can link, and an Anthropic
// link is finished on its card once the rule that names it exists. Against the real Worker and a fake Anthropic.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appears, closePage, named, openPage, press, shown, type } from '../../test-utils/page.js';
import { call, setFunds, testEnv, ORIGIN } from '../../test-utils/env.js';
import { fakeSts } from '../../test-utils/fakes/sts.js';

let env; let sts;
beforeEach(async () => {
  env = await testEnv();
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  env.PROVIDER_FETCH = sts.fetcher;
  env.PROVIDER_FLAGS = JSON.stringify({ anthropic_wif: true, openai_wif: false, twilio_links: false, elevenlabs_links: false, oidc_broker_links: false, entra_directory: false });
  await setFunds(env, 'ann', 5_000_000);
});
afterEach(closePage);

async function links() {
  localStorage.setItem('dba-local-user', 'ann');
  openPage({ at: '/app.html#links', worker: async (method, path, sent) => { const { status, body } = await call(env, method, path, sent); return Response.json(body, { status }); } });
  await import('./app.js');
  await appears('#link-form');
}

it('offers what this server can link and names the rest', async () => {
  await links();
  expect([...document.querySelectorAll('select[name="provider"] option')].map(o => o.value)).toEqual(['google', 'microsoft', 'anthropic']);
  expect(shown('#cannot-link').textContent).toBe('This site cannot link OpenAI, Twilio, ElevenLabs, or OIDC broker yet.');
  expect(shown('#github-nav').hidden).toBe(true);
});

it('finishes an Anthropic link with the rule made from its setup', async () => {
  const { body: link } = await call(env, 'POST', '/api/v1/links', { auth: 'ann', body: { provider: 'anthropic', name: 'Claude', target: { organization_id: 'org_abcd' } } });
  sts.rules.push({ provider: 'anthropic', rule: 'fdrl_mine1', exact: link.setup.subject });
  await links();
  const card = shown(`#link-${link.id}`);
  expect(card.textContent).toContain(link.setup.subject);
  expect([...card.querySelectorAll('button')].map(b => b.textContent)).not.toContain('Verify');
  // A mistyped id can be corrected, since nothing works through the link yet.
  type(`#link-${link.id} input[name="federation_rule_id"]`, 'fdrl_mine2');
  press(named('Save and verify'));
  await vi.waitFor(() => expect(shown('#flash').textContent).toContain('Claude is not verified yet: Authentication failed'));
  await vi.waitFor(() => expect(shown(`#link-${link.id} input[name="federation_rule_id"]`).value).toBe('fdrl_mine2'));
  type(`#link-${link.id} input[name="federation_rule_id"]`, 'fdrl_mine1');
  press(named('Save and verify'));
  await vi.waitFor(() => expect(shown('#flash').textContent).toContain('Claude is verified.'));
  expect(shown(`#link-${link.id} input[name="federation_rule_id"]`)).toBeNull();
  expect(shown(`#link-${link.id} h3`).textContent).toContain('live');
});

it('has no group sync panel where the sync is off', async () => {
  const { body: link } = await call(env, 'POST', '/api/v1/links', { auth: 'ann', body: { provider: 'microsoft', name: 'Entra', kinds: ['graph'], target: { tenant_id: '11111111-2222-3333-4444-555555555555', client_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' } } });
  await links();
  expect(shown(`#link-${link.id} .directory-sync`)).toBeNull();
});
