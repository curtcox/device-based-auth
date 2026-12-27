// Real local Workers only (B19 joined acceptance, todo/p2pmfa_circle.md "Order and verification"):
// a DBA circle bound account-wide to the joined owner's real Hashbin account. It shows that the
// protected person cannot publish without the circle, cannot approve or cancel the wait alone,
// cannot get around it with a plain Hashbin sign-in, and that removing an approver is announced
// and delayed a full day while the protection stays in force.
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generateKeyPair, exportPublicJwk, signJws, createProof } from '../../packages/verify/src/index.js';

const HASHBIN = resolve(process.env.HASHBIN_DIR || join(fileURLToPath(new URL('../..', import.meta.url)), '../hashbin.org'));

const MIN_WAIT_S = 20;
const DAY_MS = 86400000;

/**
 * `control` restarts Hashbin with a hashbin.org operator key (online decisions and the circle
 * provider need one) and, at the end, without it again.
 */
/** Say a joined check was skipped; with --strict (DBA_JOINED_STRICT=1) it fails instead (^joined-strict). */
export function skipCheck(message) {
  if (process.env.DBA_JOINED_STRICT === '1') throw new Error(`${message} (--strict: a skipped check fails)`);
  console.log(message);
}

export async function verifyJoinedCircle(context, control) {
  // CI's pinned Hashbin may predate circle binding (task ^joined-hashbin-pin): say so, never pass silently.
  if (!(await access(join(HASHBIN, 'src/api/circle-binding.js')).then(() => true, () => false))) {
    skipCheck(`skip circle acceptance: the Hashbin checkout at ${HASHBIN} has no circle binding yet`); return;
  }
  const suffix = crypto.randomUUID().slice(0, 8);
  const owner = context.owner; const bob = `circle-bob-${suffix}`; const carol = `circle-carol-${suffix}`; const mallory = `circle-mallory-${suffix}`;
  const call = async (site, path, { method = 'GET', body, auth = `LocalDev ${owner}`, headers = {}, raw = false } = {}) => {
    const response = await fetch(`${context[site]}${path}`, { method, headers: { ...(auth ? { Authorization: auth } : {}), ...(typeof body === 'string' ? { 'Content-Type': 'text/plain' } : body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }), signal: AbortSignal.timeout(20000) });
    const text = await response.text(); let value; try { value = JSON.parse(text); } catch { value = text; }
    return raw ? { status: response.status, body: value } : value;
  };
  const ok = async (site, path, options = {}, expected = 200) => {
    const r = await call(site, path, { ...options, raw: true });
    assert.equal(r.status, expected, `${site} ${path}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    return r.body;
  };
  const until = async (read, accept, label, ms = 30000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) { const value = await read(); if (accept(value)) return value; await new Promise(r => setTimeout(r, 500)); }
    throw new Error(`Timed out waiting for ${label}`);
  };

  // Hashbin decides online and reaches the circle provider with the hashbin.org operator's key.
  const key = (await ok('dba', '/api/v1/keys', { method: 'POST', auth: 'LocalDev operator', body: { name: `joined circle ${suffix}`, scopes: ['authorize'] } })).secret;
  await control.stop('hashbin'); await control.start('hashbin', { DBA_API_KEY: key });
  try {
    // 1. The protected person's circle: two chosen people, both must approve, a server-held wait.
    for (const who of [bob, carol]) await ok('dba', '/api/v1/dev/deposit', { method: 'POST', auth: `LocalDev ${who}`, body: { amount_microdollars: 1000000 } });
    const gate = (await ok('dba', '/api/v1/gates', { method: 'POST', body: { kind: 'circle', label: 'Joined acceptance circle', n: 2, min_wait_s: MIN_WAIT_S } })).id;
    const joinCircle = async (circle, who) => {
      const invitation = await ok('dba', `/api/v1/circles/${circle}/invitations`, { method: 'POST', headers: { 'Idempotency-Key': `${circle}-${who}` }, body: { account: who, label: who } });
      const token = decodeURIComponent(new URL(invitation.join_url).hash.slice('#circle-join/'.length));
      await ok('dba', '/api/v1/circle-invitations/accept', { method: 'POST', auth: `LocalDev ${who}`, body: { token } });
    };
    for (const who of [bob, carol]) await joinCircle(gate, who);
    await ok('dba', `/api/v1/gates/${gate}/activate`, { method: 'POST', body: {} });

    // 2. Hashbin reserves an exact binding; a DBA device of the same account consents to it.
    const draft = (await ok('hashbin', '/api/account/circle/prepare', { method: 'POST', body: { gate } })).draft;
    const saved = await ok('hashbin', '/api/account/circle');
    assert.equal(saved.draft.id, draft.id); assert(saved.resource?.startsWith(`service-circle:${draft.id}:${gate}:`));
    const pair = await generateKeyPair(false); const publicJwk = await exportPublicJwk(pair.publicKey);
    const request = await signJws({ typ: 'dba-enroll+jwt', jwk: publicJwk }, { iat: Math.floor(Date.now() / 1000), aud: ['hashbin.org'], device: { name: 'Joined circle device', kind: 'cli' },
      grants: [{ actions: ['hashbin:circle:manage'], resources: [saved.resource] }, { actions: ['hashbin:content:write'], limits: { spend_usd_per_month: 1 } }] }, pair.privateKey);
    const started = await ok('dba', '/api/v1/enrollments', { method: 'POST', auth: null, body: { request } });
    const { credential } = await ok('dba', '/api/v1/enrollments/approve', { method: 'POST', body: { request: started.request } });
    const device = async (path, options = {}) => {
      // A fresh proof each time; the account's object may ask once for its nonce after a restart.
      let r;
      for (let attempt = 0; attempt < 3; attempt++) {
        const proof = await createProof({ privateKey: pair.privateKey, publicJwk, method: options.method || 'GET', url: `${context.hashbin}${path}`, credential });
        r = await call('hashbin', path, { ...options, auth: `DBA ${credential}`, headers: { DPoP: proof }, raw: true });
        if (!/nonce/.test(JSON.stringify(r.body))) break;
      }
      return r;
    };
    const activated = await device('/api/account/circle/activate', { method: 'POST', body: { binding: draft.id, expected_account: saved.account_id, consent: true, max_cost_microdollars: draft.price_microdollars } });
    assert.equal(activated.status, 200, JSON.stringify(activated.body));
    assert.equal(activated.body.binding.state, 'active');

    // 3. Account-wide: a plain Hashbin sign-in of the same account cannot publish around the circle.
    // A protected upload names its exact operation: content id, a fresh operation id, retention,
    // price cap and type. That exact operation is what the circle approves.
    const { generate256tHash } = await import(pathToFileURL(join(HASHBIN, 'src/utils/hash256t.js')).href);
    const operation = async body => `/api/content/${await generate256tHash(new TextEncoder().encode(body))}/operations/${crypto.randomUUID()}?retention_months=1&max_cost_cents=100&content_type=text%2Fplain&expected_account=${encodeURIComponent(saved.account_id)}`;
    const text = `Joined circle acceptance ${suffix}, long enough not to be inlined in its content id.`;
    const upload = await operation(text);
    const bySession = await call('hashbin', upload, { method: 'POST', body: text, raw: true });
    assert.equal(bySession.status, 403); assert.equal(bySession.body.code, 'circle_device_required');

    // 4. The circle-approved device waits for both people and the server-held minimum wait.
    const first = await device(upload, { method: 'POST', body: text });
    assert.equal(first.status, 403, JSON.stringify(first.body)); assert.equal(first.body.code, 'gate_pending');
    const asked = Date.now(); const id = first.body.gate_request.id;
    // The protected person cannot approve their own request, nor delete the circle to escape it.
    assert.equal((await call('dba', `/api/v1/gate-requests/${id}/answer`, { method: 'POST', body: { gate, decision: 'allow' }, raw: true })).status, 403);
    assert.equal((await call('dba', `/api/v1/gates/${gate}`, { method: 'DELETE', raw: true })).body.code, 'circle_change_required');
    for (const who of [bob, carol]) {
      const item = await until(async () => (await ok('dba', '/api/v1/group-invites', { auth: `LocalDev ${who}` })).items[0], Boolean, `${who}'s circle request`);
      await ok('dba', `/api/v1/group-invites/${item.id}/answer`, { method: 'POST', auth: `LocalDev ${who}`, body: { decision: 'allow' } });
    }
    // What they approved is that upload: another one of the same device asks them again (^mp-abuse-tests).
    const swapped = `${text} swapped after the approval`;
    const other = await device(await operation(swapped), { method: 'POST', body: swapped });
    assert.equal(other.body.code, 'gate_pending', 'An approval must not carry over to another upload'); assert.notEqual(other.body.gate_request.id, id);
    // A second circle, of an account the thief holds, is not asked and cannot stand in for the bound one.
    await ok('dba', '/api/v1/dev/deposit', { method: 'POST', auth: `LocalDev ${mallory}`, body: { amount_microdollars: 1000000 } });
    const lax = (await ok('dba', '/api/v1/gates', { method: 'POST', body: { kind: 'circle', label: 'Joined acceptance circle', n: 1, min_wait_s: 15 } })).id;
    await joinCircle(lax, mallory); await ok('dba', `/api/v1/gates/${lax}/activate`, { method: 'POST', body: {} });
    const third = `${text} after a second circle`;
    assert.equal((await device(await operation(third), { method: 'POST', body: third })).body.code, 'gate_pending');
    await until(async () => (await ok('dba', '/api/v1/group-invites', { auth: `LocalDev ${bob}` })).items.filter(i => !i.answered).length, n => n >= 2, 'the bound circle asked about each upload');
    assert.deepEqual((await ok('dba', '/api/v1/group-invites', { auth: `LocalDev ${mallory}` })).items, []);
    // Both approved, yet the wait still holds.
    const early = await device(upload, { method: 'POST', body: text });
    assert.equal(early.body.code, 'gate_pending', 'Full approval must not cut the minimum wait short');
    const left = asked + MIN_WAIT_S * 1000 + 1500 - Date.now();
    if (left > 0) await new Promise(r => setTimeout(r, left));
    const published = await until(() => device(upload, { method: 'POST', body: text }), r => r.status !== 403 || r.body.code !== 'gate_pending', 'the end of the minimum wait');
    assert([200, 201].includes(published.status), JSON.stringify(published.body));

    // 5. Removing an approver is announced to both and waits a full server day; protection holds.
    const quote = await ok('dba', `/api/v1/circles/${gate}/change-quote`);
    const proposed = await ok('dba', `/api/v1/circles/${gate}/changes`, { method: 'POST', headers: { 'Idempotency-Key': `remove-${suffix}` }, body: { version: quote.version, max_cost_microdollars: quote.price_microdollars, n: 1, remove_members: [bob] } });
    const change = await until(() => ok('dba', `/api/v1/circles/${gate}/changes/${proposed.id}`), c => c.delivery?.reached === 2, 'both approvers told of the removal');
    assert.equal(change.status, 'waiting'); assert(change.effective_at >= Date.now() + DAY_MS - 60000, 'Removal must wait a full day');
    for (const who of [bob, carol]) assert((await ok('dba', '/api/v1/circle-notices', { auth: `LocalDev ${who}` })).items.length >= 1, `${who} was not told`);
    const circle = await ok('dba', `/api/v1/circles/${gate}`);
    assert.equal(circle.n, 2); assert.equal(circle.members.length, 2);
    const checked = await ok('hashbin', '/api/account/circle/check', { method: 'POST', body: {} });
    assert.equal(checked.binding.state, 'active');
    const again = await device(await operation(`${text} again`), { method: 'POST', body: `${text} again` });
    assert.equal(again.body.code, 'gate_pending', 'The pending removal must not weaken protection yet');
    // Cancelling a weakening is immediate (and keeps the stronger circle).
    assert.equal((await ok('dba', `/api/v1/circles/${gate}/changes/${proposed.id}`, { method: 'DELETE' })).status, 'cancelled');
  } finally {
    await control.stop('hashbin'); await control.start('hashbin', { DBA_API_KEY: '' });
  }
  console.log('ok circle bound account-wide in Hashbin: session bypass refused, self-approval and deletion refused, full approval waits out the minimum wait and covers one upload, a second circle cannot stand in, removal announced and held a day');
}

// Run through `npm run test:joined` (scripts/dev-joined.mjs --check): it restarts Hashbin.
