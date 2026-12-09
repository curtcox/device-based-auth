import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, runAlarms, ORIGIN } from '../test-utils/env.js';
import { price } from './utils/pricing.js';
import { createFakeGithub } from '../test-utils/fakes/github.js';
import { verifySiteEvent, verifyStandardWebhook, newWebhookSecret, inspectCredential } from '../packages/verify/src/index.js';
import { joinedSummary } from '../test-utils/joined.js';

const SEALING_KEY = JSON.stringify([{ kid: 'p1', key: btoa('0123456789abcdef0123456789abcdef') }]);
let env; let gh; let t; const realNow = Date.now;
const deliveries = [];

async function setup() {
  deliveries.length = 0;
  gh = await createFakeGithub({ now: () => t });
  gh.addInstallation({
    id: 1001,
    account: { id: 5001, login: 'acme', type: 'Organization' },
    repositories: [
      { id: 101, full_name: 'acme/api', private: true, owner: { id: 5001 } },
      { id: 102, full_name: 'acme/docs', private: false, owner: { id: 5001 } }
    ]
  });
  gh.addOAuthCode('code_alice', { user: { id: 42, login: 'alice-gh' }, installation_ids: [1001] });

  let webhookFailOnce = false;
  env = await testEnv({
    PROVIDER_FLAGS: JSON.stringify({ github_app: true }),
    GITHUB_APP_ID: gh.appId,
    GITHUB_APP_SLUG: 'dba-test-app',
    GITHUB_APP_PRIVATE_KEY: gh.appPrivateKeyPem,
    GITHUB_CLIENT_ID: gh.clientId,
    GITHUB_CLIENT_SECRET: gh.clientSecret,
    GITHUB_WEBHOOK_SECRET: gh.webhookSecret,
    PROVIDER_SEALING_KEYS: SEALING_KEY,
    PROVIDER_FETCH: async (url, init) => {
      const u = String(url);
      if (u.startsWith('https://hooks.example/')) {
        const body = typeof init.body === 'string' ? init.body : '';
        const headers = Object.fromEntries(new Headers(init.headers || {}).entries());
        deliveries.push({ kind: 'webhook', url: u, headers, body });
        if (webhookFailOnce) { webhookFailOnce = false; return new Response('try again', { status: 503 }); }
        return new Response('ok', { status: 200 });
      }
      return gh.fetcher(url, init);
    },
    JOINED_FETCH: async (url, init = {}) => {
      const u = new URL(String(url));
      if (init.method === 'POST') {
        const body = typeof init.body === 'string' ? init.body : '';
        const headers = Object.fromEntries(new Headers(init.headers || {}).entries());
        deliveries.push({ kind: u.hostname, url: u.toString(), headers, body });
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return Response.json(joinedSummary(u.hostname));
    }
  });
  env._failWebhookOnce = () => { webhookFailOnce = true; };
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  const connected = await call(env, 'POST', '/api/v1/github/installations', { auth: 'alice', body: { installation_id: 1001, code: 'code_alice' } });
  expect(connected.status).toBe(200);
}

async function sendWebhook(event, deliveryId, payload) {
  const raw = JSON.stringify(payload);
  return call(env, 'POST', '/api/v1/github/webhook', {
    headers: {
      'X-GitHub-Event': event,
      ...(deliveryId ? { 'X-GitHub-Delivery': deliveryId } : {}),
      'X-Hub-Signature-256': await gh.signWebhook(raw)
    },
    body: raw
  });
}

beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12);
  Date.now = () => t;
  await setup();
});
afterEach(() => { Date.now = realNow; });

describe('VX4(a) GitHub event routes (B12 GH4, B17 VX4)', () => {
  it('validates routes, seals secrets, quotes dry_run, refuses private URLs and agent browsers, and deletes routes', async () => {
    const dry = await call(env, 'POST', '/api/v1/github/routes?dry_run=1', { auth: 'alice', body: {} });
    expect(dry.status).toBe(200);
    expect(dry.body.op).toBe('trust_change');

    // Agent browser refused (VX13)
    const agent = await call(env, 'POST', '/api/v1/github/routes', {
      auth: 'alice',
      headers: { 'Signature-Agent': '"https://chatgpt.com"' },
      body: { events: ['push'], destination: { kind: 'webhook', url: 'https://hooks.example/gh' } }
    });
    expect(agent.status).toBe(403);
    expect(agent.body.code).toBe('agent_not_allowed');

    // Private / HTTP webhook URL refused
    const badUrl = await call(env, 'POST', '/api/v1/github/routes', {
      auth: 'alice',
      body: { events: ['push'], destination: { kind: 'webhook', url: 'https://127.0.0.1/hook' } }
    });
    expect(badUrl.status).toBe(400);
    expect(badUrl.body.code).toBe('invalid_route');

    const secret = newWebhookSecret();
    const created = await call(env, 'POST', '/api/v1/github/routes', {
      auth: 'alice',
      body: {
        events: ['push'],
        filters: { repository_ids: ['101'], refs: ['refs/heads/main'] },
        destination: { kind: 'webhook', url: 'https://hooks.example/gh', secret }
      }
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body.id).toMatch(/^rte_/);
    expect(created.body.destination.has_secret).toBe(true);
    expect(JSON.stringify(created.body)).not.toContain(secret);

    const listed = await call(env, 'GET', '/api/v1/github/routes', { auth: 'alice' });
    expect(listed.body.items).toHaveLength(1);
    expect(JSON.stringify(listed.body)).not.toContain(secret);

    const del = await call(env, 'DELETE', `/api/v1/github/routes/${created.body.id}`, { auth: 'alice' });
    expect(del.status).toBe(200);
    expect(del.body.deleted).toBe(true);
    expect((await call(env, 'GET', '/api/v1/github/routes', { auth: 'alice' })).body.items).toHaveLength(0);
  });

  it('dedupes deliveries, filters by repo/ref, delivers signed site-event+jwt + Standard Webhooks, retries transient 503, and supports Subetha and Cronly destinations', async () => {
    const secret = newWebhookSecret();
    const jwks = (await call(env, 'GET', '/.well-known/jwks.json')).body;

    // Set up Subetha joined events consent so the subetha route can mint an event token
    await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['subetha.us', 'cronly.org'] } });
    await call(env, 'GET', '/api/v1/joined?fresh=1', { auth: 'alice' });
    const consent = await call(env, 'POST', '/api/v1/joined/events', {
      auth: 'alice',
      body: { topic: '@me/github', sources: { 'devicebasedauth.org': ['github.event'] }, budget_microdollars_per_month: 100000 }
    });
    expect(consent.status, JSON.stringify(consent.body)).toBe(200);

    // Create three routes: webhook (filtered to repo 101 + refs/heads/main), subetha, cronly
    expect((await call(env, 'POST', '/api/v1/github/routes', {
      auth: 'alice',
      body: {
        events: ['push'],
        filters: { repository_ids: ['101'], refs: ['refs/heads/main'] },
        destination: { kind: 'webhook', url: 'https://hooks.example/gh', secret }
      }
    })).status).toBe(200);
    expect((await call(env, 'POST', '/api/v1/github/routes', {
      auth: 'alice',
      body: { events: ['push'], destination: { kind: 'subetha', topic: '@me/github' } }
    })).status).toBe(200);
    expect((await call(env, 'POST', '/api/v1/github/routes', {
      auth: 'alice',
      body: { events: ['release'], destination: { kind: 'cronly', job_id: 'job_deploy_1' } }
    })).status).toBe(200);

    // Non-matching ref on repo 101 only matches the unfiltered subetha route (queued: 1)
    const devPush = await sendWebhook('push', 'deliv-1', {
      installation: { id: 1001 },
      repository: { id: 101, full_name: 'acme/api' },
      ref: 'refs/heads/feature-x',
      after: 'abc123',
      sender: { id: 42 }
    });
    expect(devPush.status).toBe(200);
    expect(devPush.body.queued).toBe(1);

    // Matching push to main on repo 101 matches both webhook + subetha (queued: 2)
    env._failWebhookOnce(); // simulate 503 on first webhook attempt -> retry on second alarm
    const mainPush = await sendWebhook('push', 'deliv-2', {
      installation: { id: 1001 },
      repository: { id: 101, full_name: 'acme/api' },
      ref: 'refs/heads/main',
      after: 'def456',
      sender: { id: 42 },
      huge_untrusted_blob: 'X'.repeat(50_000)
    });
    expect(mainPush.status).toBe(200);
    expect(mainPush.body.queued).toBe(2);

    // Duplicate X-GitHub-Delivery is deduped immediately
    const dupPush = await sendWebhook('push', 'deliv-2', {
      installation: { id: 1001 }, repository: { id: 101, full_name: 'acme/api' }, ref: 'refs/heads/main'
    });
    expect(dupPush.status).toBe(200);
    expect(dupPush.body.deduped).toBe(true);
    expect(dupPush.body.queued).toBe(0);

    // Release event matches cronly route
    const rel = await sendWebhook('release', 'deliv-3', {
      action: 'published',
      installation: { id: 1001 },
      repository: { id: 101, full_name: 'acme/api' },
      release: { tag_name: 'v1.2.3' },
      sender: { id: 42 }
    });
    expect(rel.body.queued).toBe(1);

    const beforeBal = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;

    // First alarm wake-up delivers all 4 queued events (webhook gets 503 once and reschedules)
    t += 1000;
    await runAlarms(env);
    // Second alarm wake-up after 60s retries the failed webhook without double-charging!
    t += 61_000;
    await runAlarms(env);

    const afterBal = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    expect(beforeBal - afterBal).toBe(4 * price('provider_event')); // 4 events, the retry not charged twice

    // Verify webhook delivery: valid site-event+jwt AND valid Standard Webhooks signature, trimmed <= 2 KiB
    const whDeliveries = deliveries.filter(d => d.kind === 'webhook');
    expect(whDeliveries).toHaveLength(2); // 1 failed 503 + 1 retried 200
    const finalWh = whDeliveries[1];
    expect(finalWh.body.length).toBeLessThan(2048);
    expect(finalWh.body).not.toContain('huge_untrusted_blob');
    const verifiedEvent = await verifySiteEvent(finalWh.body, { jwks, issuer: ORIGIN, account: 'alice', now: Math.floor(t / 1000) });
    expect(verifiedEvent.payload.type).toBe('github.event');
    expect(verifiedEvent.payload.data.repository_id).toBe('101');
    expect(verifiedEvent.payload.data.sha).toBe('def456');
    const verifiedSw = await verifyStandardWebhook(finalWh.headers, finalWh.body, secret, { now: Math.floor(t / 1000) });
    expect(verifiedSw.ok).toBe(true);
    expect(verifiedSw.id).toBe(verifiedEvent.payload.jti);

    // Verify Subetha and Cronly deliveries
    const subethaDeliveries = deliveries.filter(d => d.kind === 'subetha.us' && d.url.endsWith('/@me/github'));
    expect(subethaDeliveries).toHaveLength(2);
    expect(subethaDeliveries[0].headers.authorization).toMatch(/^Bearer /);

    const cronlyDeliveries = deliveries.filter(d => d.kind === 'cronly.org' && d.url.includes('/jobs/job_deploy_1/trigger'));
    expect(cronlyDeliveries).toHaveLength(1);
    const cronlyEv = await verifySiteEvent(cronlyDeliveries[0].body, { jwks, issuer: ORIGIN, account: 'alice', now: Math.floor(t / 1000) });
    expect(cronlyEv.payload.data.tag_name).toBe('v1.2.3');

    // VX12 sync: a hashbin destination posts the same signed event to the hashbin.org sync.
    expect((await call(env, 'POST', '/api/v1/github/routes', { auth: 'alice', body: { events: ['push'], destination: { kind: 'hashbin', sync_id: 'syn_' + 'a'.repeat(15) } } })).status).toBe(400);
    expect((await call(env, 'POST', '/api/v1/github/routes', { auth: 'alice', body: { events: ['push'], filters: { refs: ['refs/heads/docs'] }, destination: { kind: 'hashbin', sync_id: 'syn_0123456789abcdef' } } })).status).toBe(200);
    expect((await sendWebhook('push', 'deliv-4', { installation: { id: 1001 }, repository: { id: 101, full_name: 'acme/api' }, ref: 'refs/heads/docs', after: 'fed789', sender: { id: 42 } })).body.queued).toBe(2);
    t += 1000;
    await runAlarms(env);
    const hashbinDeliveries = deliveries.filter(d => d.kind === 'hashbin.org');
    expect(hashbinDeliveries.map(d => d.url)).toEqual(['https://hashbin.org/api/imports/sync/syn_0123456789abcdef']);
    expect((await verifySiteEvent(hashbinDeliveries[0].body, { jwks, issuer: ORIGIN, account: 'alice', now: Math.floor(t / 1000) })).payload.data).toMatchObject({ repository_id: '101', ref: 'refs/heads/docs', sha: 'fed789' });
  });
});

describe('GH7 / VX7 GitHub membership webhooks and automatic offboarding', () => {
  it('updates RosterDO and account memberships on organization/team webhooks and revokes credentials on removal', async () => {
    // Link alice's GitHub identity (numeric id 42)
    expect((await call(env, 'POST', '/api/v1/dev/identities', {
      auth: 'alice', body: { provider: 'github', subject: '42', display: 'alice-gh' }
    })).status).toBe(200);

    // GitHub organization.member_added & membership.added webhooks populate RosterDO + account cache
    const orgAdd = await sendWebhook('organization', 'mem-1', {
      action: 'member_added',
      organization: { id: 5001, login: 'acme' },
      membership: { role: 'admin', user: { id: 42, login: 'alice-gh' } }
    });
    expect(orgAdd.status, JSON.stringify(orgAdd.body)).toBe(200);
    expect(orgAdd.body.membership.linked).toBe(true);
    expect(orgAdd.body.membership.roster.is).toBe(true);

    const teamAdd = await sendWebhook('membership', 'mem-2', {
      action: 'added',
      organization: { id: 5001, login: 'acme' },
      team: { id: 777, slug: 'release-eng' },
      member: { id: 42, login: 'alice-gh' }
    });
    expect(teamAdd.status).toBe(200);
    expect(teamAdd.body.membership.roster.is).toBe(true);

    // Issue a credential requiring org 5001 and team 777, with confirmation (orgs: true -> offboarded on removal)
    const device = await newDevice();
    const start = await call(env, 'POST', '/api/v1/enrollments', {
      body: { request: await device.enrollRequest({ aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'], require: { github: { org_id: '5001', team_id: '777' } } }] }) }
    });
    const approve = await call(env, 'POST', '/api/v1/enrollments/approve', {
      auth: 'alice',
      body: { request: start.body.request, confirm: { gates: [{ any: ['owner'], timeout_s: 60, on_timeout: 'allow' }], every_s: 3600 } }
    });
    expect(approve.status, JSON.stringify(approve.body)).toBe(200);
    const credential = approve.body.credential;
    const cid = inspectCredential(credential).payload.cid;
    const confirmPath = `/api/v1/credentials/${cid}/confirm`;
    const reqConfirm = await call(env, 'POST', confirmPath, { headers: await device.headers('POST', confirmPath, credential) });
    expect(reqConfirm.body.status).toBe('pending');
    const gateId = reqConfirm.body.gate_request.id;
    await call(env, 'POST', `/api/v1/gate-requests/${gateId}/answer`, { auth: 'alice', body: { gate: 'owner', decision: 'allow' } });
    const confirmed = await call(env, 'POST', confirmPath, { headers: await device.headers('POST', confirmPath, credential) });
    expect(confirmed.body.status).toBe('confirmed');

    // GitHub membership.removed webhook automatically offboards and revokes the confirmed credential!
    const teamRemove = await sendWebhook('membership', 'mem-3', {
      action: 'removed',
      organization: { id: 5001, login: 'acme' },
      team: { id: 777, slug: 'release-eng' },
      member: { id: 42, login: 'alice-gh' }
    });
    expect(teamRemove.status).toBe(200);
    expect(teamRemove.body.membership.roster.is).toBe(false);
    expect(teamRemove.body.membership.revoked).toContain(cid);

    const cred = await call(env, 'GET', `/api/v1/credentials/${cid}`, { auth: 'alice' });
    expect(cred.body.state).toBe('revoked');

    // Organization member_removed updates membership cache to live: false
    const orgRemove = await sendWebhook('organization', 'mem-4', {
      action: 'member_removed',
      organization: { id: 5001, login: 'acme' },
      membership: { user: { id: 42, login: 'alice-gh' } }
    });
    expect(orgRemove.status).toBe(200);
    expect(orgRemove.body.membership.roster.is).toBe(false);
    const memberships = await call(env, 'GET', '/api/v1/memberships', { auth: 'alice' });
    expect(memberships.body.items.every(m => !m.live)).toBe(true);
  });
});
