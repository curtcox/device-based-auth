import { checkListsForIssue, checkAudienceListsForIssue } from './address-lists.js';
import { checkNamedListsForIssue } from './named-lists.js';
import { assert } from '../../utils/errors.js';
import { CLOCK_SKEW } from '../../../packages/verify/src/credential.js';
import { rpc } from '../../utils/rpc.js';
import { charge, readBalance } from '../ledger.js';
import { signEvent, postEvent, WEBHOOK_ATTEMPTS, WEBHOOK_BACKOFF_MS } from '../../services/webhooks.js';
import { nextNotice, noticeText } from '../../services/push.js';
import { hasDbaAction } from '../../auth/reverify.js';
import { checkGatesForIssue } from '../gates.js';
import { PAGE, scheduleCompaction, credentialState, enrollmentTokenState, dashboardState } from './shared.js';
import { cancelConnectorTasks } from './mcp-tasks.js';
import { FREE_LEDGER_ISSUES_PER_DAY } from '../../services/first-party.js';
import { price as operationPrice } from '../../utils/pricing.js';
import { MINUTE, monthOf } from '../../utils/time.js';

const EVENTS_KEPT = 50;
const OUTBOX_RETRY_MS = MINUTE;
// Devices per page of GET /api/v1/devices.
const DEVICE_PAGE = 200;

/** Credentials whose issuance was itself a fresh proof of ownership (a paid sign-up, a recovery). */
const FRESH_SOURCES = Object.freeze(['signup', 'recovery']);

/** Count one use of an enrollment token, refused unless it is still active. */
async function useToken(tx, token, now) {
  const state = enrollmentTokenState(token, now);
  assert(state === 'active', 'enrollment_token_inactive', `Enrollment token is ${state}`, 403);
  token.uses += 1; token.last_used_at = now;
  await tx.put(`etok:${token.id}`, token);
}

/** Store the device a credential is issued to; was it a revoked one, now reinstated? */
async function storeDevice(tx, device, reinstate, now) {
  const existing = await tx.get(`device:${device.id}`);
  const reinstated = !!existing?.revoked_at;
  // A revoked device stays revoked unless a person who signed in recently issues to it again
  // (master plan §10); a fleet token or a delegating device never brings it back.
  assert(!reinstated || reinstate, 'device_revoked', 'This device was revoked. Only the account owner, signed in within the last few minutes, can issue to it again', 403, { device_id: device.id });
  const attested = device.attestation ? { attestation: device.attestation, key_protection: device.key_protection } : {};
  const stored = existing ? { ...existing, name: device.name || existing.name, ...attested, last_issued_at: now } : { ...device, created_at: now, last_issued_at: now };
  if (reinstated) { delete stored.revoked_at; stored.reinstated_at = now; }
  await tx.put(`device:${device.id}`, stored);
  return reinstated;
}

/** What the owner is told about an issued credential. `announce` counts those since the last notice. */
function issueNotice(device, record, { announce, reinstated, urgent }) {
  const what = `${noticeText(device.name) || 'a device'} for ${noticeText(record.aud.join(', '), 120)}`;
  const path = `#credential/${encodeURIComponent(record.cid)}`; const tag = `cred-${record.cid}`;
  if (reinstated) return { title: 'Revoked device reinstated', body: `A revoked device, ${what}, was issued a credential again.`, path, tag };
  if (urgent) return { title: 'Credential with account access issued', body: `${what} can now act on your devicebasedauth.org account.`, path, tag };
  return { title: 'Credential issued', body: `${what}${announce > 1 ? ` (and ${announce - 1} more since the last notice)` : ''}.`, path, tag: 'issued' };
}

/** What an online status read says about a stored credential. */
function statusView(cred, now) {
  // When this credential's holder last proved it is the owner: re-verified through a gate, or
  // issued by paying for a sign-up or by a recovery (done/clerk_free_accounts.md §3.3–§3.5).
  const signedInAt = Math.max(cred.reverified_at ?? 0, FRESH_SOURCES.includes(cred.source) ? cred.created_at ?? 0 : 0) || null;
  return {
    signed_in_at: signedInAt, ...(cred.confirm ? { confirm: cred.confirm, confirmed_until: cred.confirmed_until ?? 0 } : {}),
    revoked: !!cred.revoked_at, state: credentialState(cred, now), jti: cred.jti, exp: cred.exp, grants: cred.grants, aud: cred.aud, device_id: cred.device_id, jkt: cred.jkt,
    lifetime: cred.lifetime, max_exp: cred.max_exp, status: cred.status, device: cred.device, ...(cred.parent_cid ? { parent_cid: cred.parent_cid } : {}), ...(cred.home ? { home: cred.home } : {})
  };
}

/** Group `items` by `keys(item)`, which may name several groups. */
function groupBy(items, keys) {
  const groups = new Map();
  for (const item of items) for (const key of keys(item)) (groups.get(key) || groups.set(key, []).get(key)).push(item);
  return groups;
}

/** Count a webhook round for an entry whose audiences did not all answer: later, or never again. */
function backOff(item, now) {
  item.hook_attempts = (item.hook_attempts || 0) + 1;
  if (item.hook_attempts >= WEBHOOK_ATTEMPTS) { item.hooks = []; item.sessions = []; }
  else item.hook_next = now + WEBHOOK_BACKOFF_MS[item.hook_attempts - 1];
}

const hasHooks = item => Boolean(item.hooks?.length || item.sessions?.length);
const outboxDone = item => item.status_done && !hasHooks(item) && (!item.home || item.home_done);
const outboxChanged = (item, before) => item.status_done !== before.status_done || item.hooks?.length !== before.hooks?.length || item.sessions?.length !== before.sessions?.length || item.hook_attempts !== before.hook_attempts || item.home_done !== before.home_done;

/** Refuse to rotate a credential to a key that a device on this account has or had. */
async function assertFreshKey(tx, device_id) {
  // The new key's device record is written below; never over another device's, and above all
  // not over a revoked one, which would bring that key back (master plan §10).
  const taken = await tx.get(`device:${device_id}`);
  assert(!taken?.revoked_at, 'device_revoked', 'The new key belongs to a device that was revoked; rotate to a fresh key', 403, { device_id });
  assert(!taken, 'key_in_use', 'The new key already belongs to a device on this account; rotate to a fresh key', 409, { device_id });
}

/** The device record of a rotated credential's new key; the notices of a key that signs in here move along. */
async function moveToDevice(tx, cred, device, now) {
  const previous = await tx.get(`device:${cred.device_id}`);
  await tx.put(`device:${device.id}`, { ...device, created_at: now, last_issued_at: now, rotated_from: previous?.id });
  const subs = hasDbaAction(cred.grants) ? (await tx.get('push:subs')) || [] : [];
  if (subs.some(s => s.device_id === cred.device_id)) await tx.put('push:subs', subs.map(s => s.device_id === cred.device_id ? { ...s, device_id: device.id } : s));
}

const renewalsThisMonth = (cred, now) => cred.renewals?.period === monthOf(now) ? cred.renewals.count : 0;

/**
 * Credentials and devices: issuing, reading, renewing and rotating, revoking, and delivering
 * revocations (status lists and audiences' webhooks) from the outbox. Mixed into AccountDO
 * (account-do.js): `this` is the account's Durable Object.
 */
export class AccountCredentials {
  // ---- Credentials ------------------------------------------------------------

  /**
   * Charge and store a newly signed credential (and its device). The Worker signs first so the
   * stored JWS is exactly what the device receives; if the charge fails nothing is kept.
   */
  async op_store_credential({ record, gate_policies = [], extra_gates = [], device, price, charge_id, fingerprint, reinstate = false, source, enrollment_token, free_ledger = false }, now) {
    let announce = 0; let reinstated = false;
    const urgent = hasDbaAction(record.grants);
    const audienceLists = await checkAudienceListsForIssue(this.env, this.storage, record, now);
    const stored = await this.tx(async tx => {
      announce = 0; reinstated = false;
      const subscribed = (await tx.get('push:subs'))?.length > 0;
      const settings = await this.settings(tx);
      const token = enrollment_token ? await this.enrollmentToken(tx, enrollment_token) : null;
      await checkGatesForIssue(tx, [...record.grants, ...(extra_gates.length ? [{ require: { gates: [{ any: extra_gates }] } }] : [])], record.device_id, gate_policies);
      await checkListsForIssue(tx, record.grants, now, audienceLists);
      await checkNamedListsForIssue(tx, record.grants, now);
      const { issue: issuedToday = 0, issue_ledger: freeToday = 0 } = (await readBalance(tx, now, { flush: false })).day.counts ?? {}; // before this charge counts
      const paid = await charge(tx, { id: charge_id, kind: 'issue', amount: price, detail: { cid: record.cid }, receipt: { cid: record.cid, ...(fingerprint ? { fingerprint } : {}) }, annotate: state => {
        if (subscribed) announce = nextNotice(state, now, urgent);
        if (free_ledger) (state.day.counts ||= {}).issue_ledger = freeToday + 1;
      } }, now);
      // The same charge id again (an Idempotency-Key retry, two approvals of one enrollment racing):
      // hand back what the first request issued. Storing this one would be a credential nobody paid for.
      if (paid.duplicate) return this.issuedBefore(tx, paid, fingerprint, now);
      const monitorPrice = record.app_budget ? await this.startAppMonitor(tx, record, now) : 0;
      // Count the token use in the same transaction that stores the credential, so a token can never
      // issue more than max_uses even under concurrent redemptions. A throw below undoes the charge.
      if (token) {
        await useToken(tx, token, now);
        record = { ...record, enrollment_token: token.id };
      }
      assert(!free_ledger || freeToday < FREE_LEDGER_ISSUES_PER_DAY, 'issuance_limit', `An account may sign in to tally from ${FREE_LEDGER_ISSUES_PER_DAY} devices a day (UTC)`, 429, { limit: FREE_LEDGER_ISSUES_PER_DAY });
      assert(issuedToday < settings.max_issues_per_day, 'issuance_limit', `This account may issue ${settings.max_issues_per_day} credentials a day (UTC); the owner can raise the limit in the dashboard`, 429, { limit: settings.max_issues_per_day });
      reinstated = await storeDevice(tx, device, reinstate, now);
      const cred = { ...record, created_at: now, events: [{ at: now, type: 'issued', jti: record.jti, source }] };
      await tx.put(`cred:${record.cid}`, cred);
      await this.audit(tx, now, 'credential.issued', { cid: record.cid, device_id: device.id, aud: record.aud, source, ...(record.enrollment_token ? { token_id: record.enrollment_token } : {}) }, { security: urgent });
      if (reinstated) await this.audit(tx, now, 'device.reinstated', { device_id: device.id, cid: record.cid });
      await scheduleCompaction(tx, now);
      return { cid: record.cid, charged: price + monitorPrice, balance_microdollars: paid.balance_microdollars - monitorPrice };
    });
    const notice = issueNotice(device, record, { announce, reinstated, urgent });
    if (announce || (reinstated && (await this.storage.get('push:subs'))?.length)) this.notify(notice, now);
    // Security email: at once for these, in the hourly digest for the rest (account/email.js).
    if (urgent || reinstated) await this.emailNow(notice, now);
    else await this.emailDigest(now);
    return stored;
  }

  /** The enrollment token an issuance presents, by its id and secret's hash. */
  async enrollmentToken(tx, { id, hash }) {
    const token = await tx.get(`etok:${id}`);
    assert(token && token.hash === hash, 'invalid_enrollment_token', 'Enrollment token is invalid', 401);
    return token;
  }

  /** Watch a connected app's combined budget: charge its first check and wake for it. Returns the price. */
  async startAppMonitor(tx, record, now) {
    await this.checkAppBudgetConsent(tx, record.aud, now);
    const balance = await readBalance(tx, now, { flush: false });
    const monitors = { ...balance.app_budgets };
    // A bounded index keeps alarm work independent of the account's entire credential list.
    for (const cid of Object.keys(monitors)) {
      const previous = await tx.get(`cred:${cid}`);
      if (!previous || previous.revoked_at || previous.exp * 1000 <= now) delete monitors[cid];
    }
    assert(Object.keys(monitors).length < 32, 'app_limit', 'At most 32 monitored app credentials per account', 409);
    const amount = operationPrice('app_budget_check');
    await charge(tx, { kind: 'app_budget_check', amount, aggregate: true, annotate: state => { state.app_budgets = { ...monitors, [record.cid]: record.app_budget.next_check_at }; } }, now);
    await this.scheduleWake(tx, record.app_budget.next_check_at);
    return amount;
  }

  /** The credential a repeated charge id already paid for, if the request is the same one. */
  async issuedBefore(tx, receipt, fingerprint, now) {
    assert(receipt.cid && (receipt.fingerprint ?? null) === (fingerprint ?? null), 'idempotency_key_reused', 'This Idempotency-Key was already used for a different request', 422);
    const cred = await tx.get(`cred:${receipt.cid}`);
    assert(cred, 'idempotency_key_reused', 'This Idempotency-Key was already used for a different request', 422);
    return { duplicate: true, cid: cred.cid, jws: cred.jws, device_id: cred.device_id, charged: 0, balance_microdollars: (await readBalance(tx, now)).balance_microdollars };
  }

  async op_get_credential({ cid }) {
    const cred = await this.storage.get(`cred:${cid}`);
    assert(cred, 'not_found', 'Credential not found', 404);
    return cred;
  }

  async op_list_credentials({ status, audience, device_id, cursor, limit = PAGE }, now) {
    const items = []; let next = null;
    const rows = await this.storage.list({ prefix: 'cred:', ...(cursor ? { startAfter: cursor } : {}) });
    for (const [key, cred] of rows) {
      const state = credentialState(cred, now);
      if (status && state !== status) continue;
      if (audience && !cred.aud.includes(audience)) continue;
      if (device_id && cred.device_id !== device_id) continue;
      if (items.length === Math.min(limit, 200)) { next = items.at(-1).key; break; }
      const { jws: _jws, events: _events, ...summary } = cred;
      items.push({ ...summary, state, key });
    }
    return { items: items.map(({ key: _key, ...i }) => i), next_cursor: next };
  }

  async op_list_devices({ cursor }, now) {
    const page = await this.storage.list({ prefix: 'device:', ...(cursor ? { startAfter: cursor } : {}), limit: DEVICE_PAGE });
    const devices = [...page.values()];
    const creds = [...(await this.storage.list({ prefix: 'cred:' })).values()];
    // A full page may have more after it: the cursor is the last key, as for the other lists.
    const next_cursor = devices.length === DEVICE_PAGE ? [...page.keys()].at(-1) : null;
    return { items: devices.map(d => ({ ...d, credentials: creds.filter(c => c.device_id === d.id).map(c => ({ cid: c.cid, aud: c.aud, state: credentialState(c, now), exp: c.exp })) })), next_cursor };
  }

  async op_get_device({ id }, now) {
    const device = await this.storage.get(`device:${id}`);
    assert(device, 'not_found', 'Device not found', 404);
    const creds = [...(await this.storage.list({ prefix: 'cred:' })).values()].filter(c => c.device_id === id);
    return { ...device, credentials: creds.map(({ jws: _jws, ...c }) => ({ ...c, state: credentialState(c, now) })) };
  }

  /**
   * Why a DPoP proof presented to devicebasedauth.org's own API is not taken, or null. DPoP does not
   * sign the body, so a proof seen once (a logging proxy, a leaked header) must not be accepted
   * again with another body. The account's single DO instance makes this a global check, except
   * that its memory starts empty when the object starts: a proof whose iat is less than
   * CLOCK_SKEW seconds after that could have been accepted by the object before (a verifier takes
   * an iat up to CLOCK_SKEW in its future), so it must carry this object's nonce, and gets
   * { nonce_required, dpop_nonce } otherwise (the Worker answers 401 use_dpop_nonce).
   */
  proofRefusal({ proof_key, proof_exp, proof_iat, proof_nonce, proof_nonce_issued_at }, now) {
    // An RTT nonce the Worker checked (B10 N8) was issued after this object started, so no proof
    // made before a restart can carry it: it does the epoch nonce's job (network_constraints §7.1.1).
    const fresh = proof_nonce === this.dpopNonce || (Number.isFinite(proof_iat) && proof_iat * 1000 >= this.startedAt + CLOCK_SKEW * 1000)
      || (Number.isFinite(proof_nonce_issued_at) && proof_nonce_issued_at >= this.startedAt);
    if (!fresh) return { exists: true, nonce_required: true, dpop_nonce: this.dpopNonce };
    const nowSeconds = Math.floor(now / 1000);
    for (const [key, exp] of this.proofs) { if (exp > nowSeconds) break; this.proofs.delete(key); }
    if (this.proofs.has(proof_key)) return { exists: true, replayed: true };
    this.proofs.set(proof_key, proof_exp);
    return null;
  }

  /** Online status for one credential (used by the API's own DBA-credential auth and renewals). */
  async op_credential_status({ cid, with_jws = false, rate, session, addr, ...proof }, now) {
    if (rate) await this.op_rate_limit(rate, now);
    const cred = await this.storage.get(`cred:${cid}`);
    // A dashboard device (dba:session) is a sign-in too: report whether the dashboard gate holds it.
    const dashboard = session ? await dashboardState(this.storage, session, now) : undefined;
    const dashboard_net = session ? await this.dashboardNet(this.storage, session, addr, now) : undefined;
    if (dashboard_net === 'denied') await this.noteDashboardDenial(addr, now);
    if (!cred) return { exists: false, revoked: true };
    const refused = proof.proof_key ? this.proofRefusal(proof, now) : null;
    if (refused) return refused;
    return { exists: true, dpop_nonce: this.dpopNonce, ...(dashboard ? { dashboard } : {}), ...(dashboard_net ? { dashboard_net } : {}), ...(with_jws ? { jws: cred.jws } : {}), ...statusView(cred, now) };
  }

  async revokeOne(tx, cred, now, reason) {
    if (cred.revoked_at) return false;
    cred.revoked_at = now; cred.revoked_reason = reason;
    cred.events = [...cred.events, { at: now, type: 'revoked', reason }].slice(-EVENTS_KEPT);
    await tx.put(`cred:${cred.cid}`, cred);
    if (cred.purpose === 'connector') await cancelConnectorTasks(tx, cred.cid, this.mcpTasks);
    // One outbox entry carries both jobs: publish the status bit, and tell each audience that has a
    // revocation webhook (B1) — for the credential itself and for any sign-in sessions it opened
    // (spec/events.md §5b). Sharing the entry keeps the success path free of extra writes.
    const sessions = cred.sign_ins ? Object.entries(cred.sign_ins).map(([aud, { sid, sub }]) => ({ aud, sid, sub })) : [];
    await tx.put(`outbox:${cred.cid}`, { shard: cred.status.shard, idx: cred.status.idx, at: now, cid: cred.cid, jti: cred.jti, exp: cred.exp, uri: cred.status.uri, hooks: [...new Set([...cred.aud, ...(cred.revocation_observers || [])])], ...(sessions.length ? { sessions } : {}), ...(cred.home ? { home: cred.home.acct, issuer: cred.issuer_acct } : {}) });
    await this.audit(tx, now, 'credential.revoked', { cid: cred.cid, reason });
    return true;
  }

  /** The credentials a revocation names; a device it names is marked revoked too. */
  async revocationTargets(tx, { cid, device_id, all, audience, app, home }, now) {
    if (cid) {
      const cred = await tx.get(`cred:${cid}`);
      // `home`: another account revoking a credential linked to it (api/device-links.js).
      assert(cred && (!home || cred.home?.acct === home), 'not_found', 'Credential not found', 404);
      return [cred];
    }
    assert(device_id || all || app, 'invalid_request', 'Name a credential, a device, an app, or all');
    if (device_id) {
      const device = await tx.get(`device:${device_id}`); assert(device, 'not_found', 'Device not found', 404);
      if (!device.revoked_at) { device.revoked_at = now; await tx.put(`device:${device_id}`, device); }
    }
    return [...(await tx.list({ prefix: 'cred:' })).values()].filter(cred => (!device_id || cred.device_id === device_id) && (!audience || cred.aud.includes(audience))
      && (!app || (cred.app?.origin === app.origin && cred.app?.name === app.name)));
  }

  /** Revoke one credential, every credential of a device, or every credential (optionally for one audience). */
  async op_revoke({ cid, device_id, all, audience, app, home, reason = 'revoked by owner' }, now) {
    let ended = null;
    const revoked = await this.tx(async tx => {
      const targets = await this.revocationTargets(tx, { cid, device_id, all, audience, app, home }, now);
      ended = device_id ? await this.endNoticesOf(tx, await tx.get(`device:${device_id}`), now) : null;
      const done = [];
      for (const cred of targets) if (await this.revokeOne(tx, cred, now, reason)) done.push(cred.cid);
      // Credentials a revoked device delegated are revoked with it (transitively).
      const every = [...(await tx.list({ prefix: 'cred:' })).values()];
      for (let i = 0; i < done.length; i++) {
        for (const child of every) if (child.parent_cid === done[i] && await this.revokeOne(tx, child, now, `issuer ${done[i]} revoked`)) done.push(child.cid);
      }
      return done;
    });
    if (ended) this.tellNoticesEnded(ended, now);
    await this.deliverOutbox(now, { send: false });
    const pinst = revoked.length ? [...(await this.storage.list({ prefix: 'pinst:' })).values()] : [];
    return { revoked, count: revoked.length, ...(pinst.length ? { _provider_installs: pinst } : {}) };
  }

  /**
   * Push revocations to the status-list shards (retried by alarm until delivered) and to the
   * revocation webhooks of the credentials' audiences (WEBHOOK_ATTEMPTS rounds, then dropped:
   * webhooks only speed things up, the status lists stay authoritative). Returns the time the
   * outbox next needs attention, or null. send=false publishes status bits only and leaves the
   * webhook calls to an alarm that fires at once, so a revoke never waits on someone's endpoint.
   */
  async deliverOutbox(now = Date.now(), { send = true } = {}) {
    let nextAt = null; const later = at => { nextAt = nextAt === null ? at : Math.min(nextAt, at); };
    let failed = false; let startAfter;
    // Page through the outbox, so entries waiting on a webhook's backoff never hide newer ones.
    for (let page = 0; page < 10; page++) {
      const result = await this.deliverOutboxPage(now, send, startAfter, later);
      failed ||= result.failed;
      if (!result.last) break;
      startAfter = result.last;
      if (page === 9) later(now + 1000);
    }
    if (nextAt !== null) await this.alarmBy(nextAt);
    return { delivered: !failed, next_at: nextAt };
  }

  /** One page (≤ 100 entries) of deliverOutbox. Returns { failed, last } (last: key to continue after). */
  async deliverOutboxPage(now, send, startAfter, later) {
    const pending = await this.storage.list({ prefix: 'outbox:', limit: 100, ...(startAfter ? { startAfter } : {}) });
    if (!pending.size) return { failed: false, last: null };
    const items = new Map([...pending].map(([key, item]) => [key, { ...item }]));

    const retry = () => later(now + OUTBOX_RETRY_MS);
    const published = await this.publishRevocations([...items.values()].filter(item => !item.status_done));
    const homesTold = await this.tellHomes([...items.values()].filter(item => item.home && !item.home_done));
    const failed = !published || !homesTold;
    if (failed) retry();
    const hooked = [...items.values()].filter(hasHooks);
    if (hooked.length && !await this.sendRevocationHooks(hooked, send, now)) retry();

    for (const [key, item] of items) {
      if (outboxDone(item)) { await this.storage.delete(key); continue; }
      if (hasHooks(item)) later(Math.max(item.hook_next ?? 0, now));
      if (outboxChanged(item, pending.get(key))) await this.storage.put(key, item);
    }
    return { failed, last: pending.size === 100 ? [...pending.keys()].pop() : null };
  }

  /** Set the entries' bits in their status-list shards. Did every shard answer? */
  async publishRevocations(items) {
    let ok = true;
    for (const [shard, group] of groupBy(items, item => [item.shard])) {
      try {
        await rpc(this.env.STATUS, `shard-${shard}`, 'revoke', { indexes: group.map(item => item.idx) });
        for (const item of group) item.status_done = true;
      } catch { ok = false; }
    }
    return ok;
  }

  /** A credential linked to its device's home account leaves that account's held list (home-links.js). */
  async tellHomes(items) {
    let ok = true;
    for (const item of items) {
      try { await rpc(this.env.ACCOUNTS, item.home, 'held-update', { acct: item.issuer, cid: item.cid, revoked: true }); item.home_done = true; }
      catch { ok = false; }
    }
    return ok;
  }

  /** Post due revocations to their audiences' webhooks (none unless `send`). Could the registry be read? */
  async sendRevocationHooks(items, send, now) {
    const names = [...new Set(items.flatMap(item => [...(item.hooks || []), ...(item.sessions || []).map(s => s.aud)]))];
    let urls;
    try { urls = await rpc(this.env.REGISTRY, 'global', 'webhooks', { names }); } catch { return false; }
    // Most audiences have no webhook: forget them before anything is written.
    for (const item of items) {
      if (item.hooks?.length) item.hooks = item.hooks.filter(aud => urls[aud]);
      if (item.sessions?.length) item.sessions = item.sessions.filter(s => urls[s.aud]);
    }
    const due = send ? items.filter(item => hasHooks(item) && (item.hook_next ?? 0) <= now) : [];
    for (const [aud, group] of groupBy(due, item => item.hooks || [])) {
      if (await this.postRevoked(aud, urls[aud], group, now)) for (const item of group) item.hooks = item.hooks.filter(name => name !== aud);
    }
    for (const [aud, group] of groupBy(due, item => (item.sessions || []).map(s => s.aud))) {
      if (await this.postRevokedSessions(aud, urls[aud], group, now)) for (const item of group) item.sessions = item.sessions.filter(s => s.aud !== aud);
    }
    for (const item of due) if (hasHooks(item)) backOff(item, now);
    return true;
  }

  async postRevoked(aud, url, items, now) {
    try {
      const credentials = items.map(i => ({ cid: i.cid, jti: i.jti, exp: i.exp, revoked_at: Math.floor(i.at / 1000), status: { idx: i.idx, uri: i.uri } }));
      const event = await signEvent(this.env, aud, 'credentials.revoked', { credentials }, now);
      return (await postEvent(this.env, url, event.jws)).ok;
    } catch { return false; }
  }

  async postRevokedSessions(aud, url, items, now) {
    try {
      const sessions = items.flatMap(i => (i.sessions || []).filter(s => s.aud === aud).map(s => ({ sid: s.sid, sub: s.sub, revoked_at: Math.floor(i.at / 1000) })));
      const event = await signEvent(this.env, aud, 'sessions.revoked', { sessions }, now);
      return (await postEvent(this.env, url, event.jws)).ok;
    } catch { return false; }
  }

  /**
   * Store a renewed (or rotated) version. Rotation keeps the credential id but moves it to a new
   * key and status index, and revokes the old index so old copies stop working everywhere.
   */
  async op_renew({ cid, from_jti, update, price, charge_id, rotation, recovery = false }, now) {
    let announce = 0; let rotated = null;
    const result = await this.tx(async tx => {
      announce = 0;
      const cred = await tx.get(`cred:${cid}`);
      assert(cred, 'not_found', 'Credential not found', 404);
      assert(!cred.revoked_at, 'revoked', 'Credential has been revoked', 403);
      assert(cred.jti === from_jti, 'superseded', 'Only the current version of a credential can be renewed', 409);
      if (rotation) await assertFreshKey(tx, rotation.device.id);
      const cap = (await this.settings(tx)).max_renewals_per_credential_per_month;
      const used = renewalsThisMonth(cred, now);
      // A recovery renewal (issuer key withdrawn) is DBA's doing, not the device's: it neither
      // counts against the renewal cap nor costs anything unless it also rotates. It can happen
      // once per credential per withdrawn key, since the result is signed by the active key.
      const free = recovery && !rotation;
      assert(free || cap === null || used < cap, 'renewal_limit', `This credential has been renewed ${used} times this month, the account's limit; the owner can raise it in the dashboard`, 429, { limit: cap });
      // A rotation moves a credential to a new key: announced like an issuance.
      const subscribed = rotation && (await tx.get('push:subs'))?.length > 0;
      rotated = rotation ? cred : null;
      const paid = free ? null : await charge(tx, { id: charge_id, kind: rotation ? 'rotate' : 'renew', amount: price, detail: { cid }, annotate: subscribed ? state => { announce = nextNotice(state, now, hasDbaAction(cred.grants)); } : undefined }, now);
      if (rotation) await tx.put(`outbox:${cid}:${cred.status.idx}`, { shard: cred.status.shard, idx: cred.status.idx, at: now });
      const type = rotation ? 'rotated' : recovery ? 'recovered' : 'renewed';
      const next = { ...cred, ...update, renewed_at: now, renewals: { period: monthOf(now), count: used + (free ? 0 : 1) }, events: [...cred.events, { at: now, type, jti: update.jti }].slice(-EVENTS_KEPT) };
      await tx.put(`cred:${cid}`, next);
      if (rotation) await moveToDevice(tx, cred, rotation.device, now);
      await this.audit(tx, now, `credential.${type}`, { cid, jti: update.jti }, { security: !!rotation && hasDbaAction(cred.grants) });
      return { cid, jti: update.jti, charged: free ? 0 : price, ...(paid ? { balance_microdollars: paid.balance_microdollars } : {}) };
    });
    if (rotated) {
      const more = announce > 1 ? ` (and ${announce - 1} more issuances since the last notice)` : '';
      const notice = { title: 'Credential moved to a new key', body: `${noticeText(rotated.device?.name) || 'A device'} rotated its credential for ${noticeText(rotated.aud.join(', '), 120)} to a new key${more}.`, path: `#credential/${encodeURIComponent(cid)}`, tag: hasDbaAction(rotated.grants) ? `cred-${cid}` : 'issued' };
      if (announce) this.notify(notice, now);
      if (hasDbaAction(rotated.grants)) await this.emailNow(notice, now);
      else await this.emailDigest(now);
    }
    if (rotation) await this.deliverOutbox(now);
    return result;
  }
}
