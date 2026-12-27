// @vitest-environment jsdom
// Trusted sign-in issuers on the Account page (^issuers-page), against the real Worker.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appears, closePage, openPage, press, shown } from '../../test-utils/page.js';
import { call, setFunds, testEnv } from '../../test-utils/env.js';
import { clerkToken as token, signedInAs as as } from '../../test-utils/clerk.js';

const CLAUDE = 'https://identity.anthropic.com/issuers/acme';
let env;
beforeEach(async () => {
  env = Object.assign(await testEnv(), {
    CLERK_SECRET_KEY: 'sk_test', CLERK_VERIFY_TOKEN: async given => JSON.parse(atob(given)),
    CLERK_FETCH: async () => Response.json({ external_accounts: [], email_addresses: [] })
  });
  await call(env, 'POST', '/api/v1/account', as('user_ann'));
  await setFunds(env, 'user_ann', 5_000_000);
});
afterEach(closePage);

const trust = issuer => call(env, 'POST', '/api/v1/assertion-issuers', { ...as('user_ann'), body: { issuer } });
const trusted = async () => (await call(env, 'GET', '/api/v1/assertion-issuers', as('user_ann'))).body.items.map(i => i.issuer);
const says = text => vi.waitFor(() => expect(shown('#flash').textContent + shown('#trusted-issuers').textContent).toContain(text));

async function open(at = '/app.html#issuers') {
  const user = { id: 'user_ann', externalAccounts: [] };
  const clerk = { user, session: { getToken: async () => token('user_ann') }, load: async () => {}, addListener(f) { f({ user }); return () => {}; } };
  openPage({
    at, clerk,
    answers: { 'GET /api/public/config': { ...(await call(env, 'GET', '/api/public/config')).body, local: false, clerk_publishable_key: 'pk_test' } },
    worker: async (method, path, sent) => { const { status, body } = await call(env, method, path, sent); return Response.json(body, { status }); }
  });
  vi.stubGlobal('Clerk', clerk);
  await import('./app.js');
  return appears('#trusted-issuers');
}

describe('trusted sign-in issuers', () => {
  it('are where the notice about a new one leads', async () => {
    await trust(CLAUDE);
    const scrolled = vi.fn(); Element.prototype.scrollIntoView = function scroll() { scrolled(this.id); };
    try { await open(); await vi.waitFor(() => expect(scrolled).toHaveBeenCalledWith('issuers')); }
    finally { delete Element.prototype.scrollIntoView; }
    expect(document.querySelector('#app-nav a[aria-current]').hash).toBe('#account');
    expect(shown('#trusted-issuers table').textContent).toContain(`${CLAUDE}A Claude organization, trusted since `);
  });

  it('stop being trusted once asked twice, and only that one', async () => {
    await trust(CLAUDE); await trust('https://idp.example.com');
    await open();
    const row = [...document.querySelectorAll('#trusted-issuers tr')].find(r => r.textContent.includes(CLAUDE));
    const stop = row.querySelector('button');
    expect(document.getElementById(stop.getAttribute('aria-describedby')).textContent).toContain('up to 15 minutes');
    stop.click();
    expect(await trusted()).toHaveLength(2);
    const sure = await vi.waitFor(() => { const b = [...row.querySelectorAll('button')].find(x => x !== stop || x.textContent !== 'Stop trusting'); if (!b) throw new Error('no second question'); return b; });
    sure.click();
    await says(`${CLAUDE} is no longer trusted.`);
    expect(await trusted()).toEqual(['https://idp.example.com']);
  });

  it('can be added by hand, and a refusal says why', async () => {
    await open();
    expect(shown('#trusted-issuers').textContent).toContain('No issuer is trusted.');
    const add = async issuer => { shown('#trust-issuer input').value = issuer; press('#trust-issuer button'); };
    await add('https://idp.example.com/?x=1');
    await says('plain https URL');
    await add('https://idp.example.com');
    await says('https://idp.example.com is trusted now.');
    expect(await trusted()).toEqual(['https://idp.example.com']);
    expect(shown('#trusted-issuers table').textContent).toContain('An identity provider');
  });
});
