import { assert } from '../../utils/errors.js';
import { randomId } from '../../utils/ids.js';
import { withSharedClaims } from './shared-claims.js';
import { b64u } from '../../../packages/verify/src/jose.js';
import { describeGateRequirement, policyRequirements } from '../../../packages/verify/src/grants.js';
import { ipInCidr } from '../../../packages/verify/src/ip.js';
import { checkNetClient } from '../../../packages/verify/src/net.js';
import { onlineResolver } from '../../services/online-dns.js';
import { price } from '../../utils/pricing.js';
import { charge } from '../ledger.js';
import { isLedgerOnly } from '../../services/first-party.js';
import { ACR, FACTOR_KINDS, gateActive, gateKey, loadGates, looseningEntries, meetsAcr, meetsPolicy, signInClaims, signInGateLists } from '../gates.js';
import { canMeet } from '../circle-people.js';
import { answerRequest, findRequest, gateSignature, refusalCode, requestKey } from '../gate-requests.js';
import { howPassed } from '../how-passed.js';
import { askGates, newAsking, openAsk, sendAsked, waitingFor } from './gate-asking.js';
import { dashboardState } from './shared.js';
import { DASHBOARD_NET_PASS_MS } from './dashboard-net.js';
import { approvalTimeout } from '../../services/approval-timeout.js';
import { DAY, MINUTE } from '../../utils/time.js';

// A confirmed dashboard session stays confirmed this long (Clerk sessions last at most a week).
const CONFIRMED_SESSION_MS = 7 * DAY;

const signInDenied = (code, message) => ({ status: 'denied', code, message });

/**
 * The network rule's latency part against what the Worker measured: null once it passes, else the
 * answer to return (another sample is needed, or the sign-in is refused).
 */
function latencyAnswer(latency, rtt, client_id) {
  if (!latency || rtt?.rtt_ms <= latency.max_rtt_ms) return null;
  const left = latency.samples - (rtt?.samples ?? 0);
  if (left > 0) return { status: 'rtt_needed', rtt: { max_rtt_ms: latency.max_rtt_ms, samples_left: left } };
  return signInDenied('net_not_allowed', `Your devicebasedauth.org account allows signing in to ${client_id} only within ${latency.max_rtt_ms} ms of devicebasedauth.org (best measured: ${rtt?.rtt_ms ?? 'none'} ms)`);
}

/** The answer to a sign-in whose gates refused it. */
const gatesRefused = (req, client_id) => {
  const code = refusalCode(req);
  return signInDenied(code, {
    by_timeout_refused: `Nobody answered in time, and ${client_id} does not accept sign-ins allowed by silence`,
    identity_check_expired: 'By the time everyone had answered, the check that it is you was over ten minutes old. Sign in again to have it repeated'
  }[code] ?? 'The sign-in was not approved');
};

/** Why a sign-in with no gate cannot finish now (refused, or to be timed first), or a falsy value. */
function ungatedRefusal(policy, wanted, client_id, timing) {
  if (policy?.require) return signInDenied('gate_required', `${client_id} requires a sign-in gate; add one for it in your devicebasedauth.org dashboard`);
  if (!meetsAcr(ACR.session, wanted)) return signInDenied('acr_not_met', `${client_id} asked for a gated sign-in (acr_not_met); add a sign-in gate in your devicebasedauth.org dashboard`);
  return timing();
}

/** The refusal when the owner's gates are not of the kinds the site requires, or null. */
async function policyRefusal(tx, policy, entries, client_id) {
  if (!policy?.require) return null;
  const { unmet } = meetsPolicy(entries, policy, await loadGates(tx, entries.flatMap(e => e.any)));
  return unmet === undefined ? null : signInDenied('gate_required', `${client_id} requires other sign-in gates: ${policy.all ? 'a separate entry with ' : ''}${describeGateRequirement(policyRequirements(policy)[unmet])}`);
}

/**
 * Gated sign-ins and confirmations: sign-in gate settings, Sign in with devicebasedauth.org and its
 * authorization codes, periodic confirmation of credentials, and the dashboard's own sign-in gate
 * with its recovery codes. Mixed into AccountDO (account-do.js): `this` is the account's Durable
 * Object.
 */
export class AccountSignIn {
  // ---- Sign-in gates (done/additional_gates.md §3.3, §5.1) ----------------------

  async op_get_sign_in_gates() {
    return (await this.storage.get('signin_gates')) || { default: null, audiences: {}, dashboard: null };
  }

  /** Store sign-in gate settings (cleaned by the Worker); every gate must exist and be set up. */
  async op_put_sign_in_gates({ settings, account, addr = null, confirm_excludes_me = false }, now) {
    // A change that loosens a list (removes it, or lets more gates or a timeout pass) waits for the
    // current gates of that list, so a stolen session cannot switch them off (plan §3.3). The
    // request is keyed by the exact change: approving one change approves only that one.
    const change = b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(settings)))));
    let asking = newAsking();
    const next = await this.tx(async tx => {
      asking = newAsking();
      const current = (await tx.get('signin_gates')) || { default: null, audiences: {}, dashboard: null };
      const merged = mergedSettings(current, settings);
      const loosening = await heldLoosening(tx, current, merged);
      const held = loosening.length ? await this.approveLoosening(tx, { account, change, loosening }, asking, now) : null;
      if (held) return held;
      await requireLiveLists(tx, merged);
      await requireUsableGates(tx, current, merged);
      await this.requireWayBackIn(tx, current, merged, { addr, confirm_excludes_me });
      await tx.put('signin_gates', merged);
      await this.audit(tx, now, 'sign_in_gates.changed', { before: current, after: merged, ...(loosening.length ? { approved_by_gates: true } : {}) });
      return merged;
    });
    await sendAsked(this, account, asking, now);
    if (next.status) return next;
    await this.alert({ title: 'Sign-in gates changed', body: 'The gates that confirm sign-ins to your account were changed. If that was not you, sign in and check your account.', path: '#gates', tag: 'sign-in-gates' }, now);
    return next;
  }

  /** Ask the gates a change loosens to approve it: null once they have, else the answer to return. */
  async approveLoosening(tx, { account, change, loosening }, asking, now) {
    const candidate = { gates: loosening, fail_open: false };
    const subject = { purpose: 'settings', action: 'sign_in_gates', audience: 'devicebasedauth.org', requester: `settings:${change}`, signature: gateSignature(candidate) };
    const req = await askGates(this, tx, { cred: { device_id: null, device: { name: 'Change to sign-in gates' } }, subject, candidate, rateKey: 'settings' }, asking, now);
    if (req.rate_limited) return { status: 'denied', code: 'gate_rate_limited' };
    if (req.outcome === 'deny') return { status: 'denied', code: refusalCode(req) };
    if (req.outcome !== 'allow') return waitingFor(this.env, account, tx, req, now);
    await tx.delete(requestKey(req.id));
    return null;
  }

  /**
   * Settings that could lock the owner out of the dashboard need recovery codes first (plan §5.2):
   * its network rule (done/dashboard_net_rule.md §5), or a gate that denies on timeout (a lost
   * phone). A rule that shuts out this very request must be confirmed too.
   */
  async requireWayBackIn(tx, current, merged, { addr, confirm_excludes_me }) {
    const rule = merged.net?.dashboard ?? null;
    const deniesOnTimeout = Boolean(merged.dashboard?.some(e => e.on_timeout !== 'allow'));
    if (!rule && !deniesOnTimeout) return;
    const hasCodes = ((await tx.get('recovery'))?.hashes?.length ?? 0) > 0;
    if (rule) assert(hasCodes, 'recovery_codes_required', 'Make recovery codes first (POST /api/v1/settings/recovery-codes): they are how you get into your dashboard from outside its networks', 409);
    const changed = rule && JSON.stringify(rule) !== JSON.stringify(current.net?.dashboard ?? null);
    if (changed && !confirm_excludes_me && !await this.dashboardAddrAllowed(tx, rule, addr)) {
      assert(false, 'net_rule_excludes_you', `This rule does not include the address you are using now (${addr ?? 'unknown'}): your next dashboard request would be refused. Send it again with confirm_excludes_me: true if that is what you want.`, 409, { address: addr });
    }
    if (deniesOnTimeout) assert(hasCodes, 'recovery_codes_required', 'Make recovery codes first (POST /api/v1/settings/recovery-codes): a dashboard gate that denies on timeout could otherwise lock you out', 409);
  }

  /**
   * A sign-in through Sign in with devicebasedauth.org (done/additional_gates.md §5.1): resolve its
   * gates (the account's for this site, or its default; and the site's policy), open or read their
   * request, and once they pass (or when there are none) store the authorization code with the
   * claims to put in the ID token. One account request either way, as before gates.
   * Returns { status: 'stored' | 'pending' | 'denied', … }.
   */
  /** Does the sign-in's address pass the rule: its CIDRs, the account's own lists, or the resolved names? */
  async signInAddressAllowed(tx, net, addr, dns) {
    if (typeof addr !== 'string') return false;
    const a = net.client.addresses;
    if ((a.cidrs || []).some(c => ipInCidr(addr, c))) return true;
    const lists = {};
    for (const l of a.lists || []) { const meta = await tx.get(`adl:${l.id}`); if (meta && !meta.deleted_at) lists[l.id] = { cidrs: await this.loadCidrs(tx, meta) }; }
    const reasons = [];
    checkNetClient({ addresses: a }, { location: { network: { ip: addr } }, address_lists: lists, dns, online: false }, reasons, {});
    return reasons.length === 0;
  }

  async op_sign_in({ account, client_id, policy = null, acr_values = '', requester, device_id = null, device_name = null, code, addr = null, rtt = null }, now) {
    let asking = newAsking();
    const wanted = acr_values.split(' ').filter(Boolean);
    // DNS names in the network rule are resolved before the transaction (a fetch cannot wait inside it).
    const names = signInNet((await this.storage.get('signin_gates')) || {}, client_id)?.client.addresses?.dns?.names ?? [];
    const dns = names.length && typeof addr === 'string' ? await onlineResolver(this.env).resolveAll(names) : {};
    const result = await this.tx(async tx => {
      asking = newAsking();
      const settings = (await tx.get('signin_gates')) || {};
      const entries = settings.audiences?.[client_id] ?? settings.default ?? null;
      // The account's sign-in network rule (B10 N8): checked before any gate is asked.
      const net = signInNet(settings, client_id);
      if (net?.client.addresses && !await this.signInAddressAllowed(tx, net, addr, dns)) return signInDenied('net_not_allowed', `Your devicebasedauth.org account allows signing in to ${client_id} only from the networks you listed`);
      // Latency (done/signin_latency.md): the Worker times the sign-in with RTT nonces; until
      // the rule's samples are taken, ask for another instead of deciding. A gated sign-in is
      // timed once, when its request opens (the page's later polls are not timed again).
      const latency = net?.client.latency;
      const timing = () => latencyAnswer(latency, rtt, client_id);
      const dbaNet = rttMs => net ? { ...(net.client.addresses ? { addr_ok: true } : {}), ...(latency ? { rtt_ms: rttMs } : {}) } : null;
      const store = async (claims, rttMs = rtt?.rtt_ms) => {
        await tx.put(`code:${code.id}`, { ...await withSharedClaims(tx, code), ...claims, ...(net ? { dba_net: dbaNet(rttMs) } : {}), amr: [...new Set([...code.amr, ...(claims.amr || [])])], created_at: now });
        const alarm = await tx.getAlarm();
        if (!alarm || alarm > now + 10 * MINUTE) await tx.setAlarm(now + 10 * MINUTE);
        return { status: 'stored' };
      };
      if (!entries) {
        return ungatedRefusal(policy, wanted, client_id, timing) || store({ acr: ACR.session });
      }
      const candidate = { gates: entries, fail_open: policy?.fail_open !== false };
      const unsuitable = await policyRefusal(tx, policy, entries, client_id);
      if (unsuitable) return unsuitable;
      const subject = { purpose: 'sign_in', action: 'sign_in', audience: client_id, requester, signature: gateSignature(candidate) };
      let req = await findRequest(tx, subject, now);
      if (req) await this.refreshed(tx, req, now, asking.byTimeout);
      else {
        const timed = timing();
        if (timed) return timed;
        const stamp = latency ? { rtt_ms: rtt.rtt_ms } : null;
        req = await openAsk(this, tx, { cred: { device_id, device: { name: device_name } }, subject, candidate, rateKey: requester, stamp }, asking, now);
        if (req.rate_limited) return signInDenied('gate_rate_limited', 'Too many sign-in approvals were asked for; wait and try again');
      }
      if (req.outcome === 'deny') return gatesRefused(req, client_id);
      if (req.outcome === 'allow') {
        const claims = signInClaims(howPassed(req), !!req.by_timeout);
        if (!meetsAcr(claims.acr, wanted)) return signInDenied('acr_not_met', `${client_id} asked for a sign-in approved by an answer (acr_not_met), but nobody answered in time`);
        await tx.delete(requestKey(req.id));
        return store(claims, req.rtt_ms);
      }
      return waitingFor(this.env, account, tx, req, now, { here: true });
    });
    await sendAsked(this, account, asking, now);
    return result;
  }

  // ---- Periodic confirmation (done/additional_gates.md §3.4, §5.3) ------------------------

  /**
   * Confirm a credential that carries confirm: open (or read) its `confirm` gate request; once its
   * gates pass, record confirmed_until (now + every_s) and return the claims the Worker signs into
   * a dba-confirmation+jwt. Charged the confirmation price when one is issued.
   */
  async op_confirm_credential({ account, cid, approval_timeout_seconds }, now) {
    const approvalSeconds = approvalTimeout(approval_timeout_seconds);
    let asking = newAsking();
    const result = await this.tx(async tx => {
      asking = newAsking();
      const cred = await tx.get(`cred:${cid}`);
      assert(cred && !cred.revoked_at, 'revoked', 'Credential has been revoked', 403);
      assert(cred.app_budget?.exceeded_month !== new Date(now).toISOString().slice(0, 7), 'app_budget_exceeded', 'This app reached its combined monthly budget; confirmation is paused until next month', 403);
      assert(cred.confirm, 'no_confirmation', 'This credential does not need confirmation', 409);
      const candidate = { gates: cred.confirm.gates.map(e => ({ any: e.any, timeout_s: e.timeout_s ?? 900, on_timeout: e.on_timeout ?? 'deny', ...(e.min_wait_s ? { min_wait_s: e.min_wait_s } : {}) })), fail_open: true };
      // A pending-window preference still requires an explicit gate answer.
      // Keep automatic allow deadlines exactly as the owner signed them.
      if (approvalSeconds !== undefined) for (const entry of candidate.gates) {
        if (entry.on_timeout === 'deny') entry.timeout_s = Math.max(entry.timeout_s, approvalSeconds);
      }
      const subject = { purpose: 'confirm', action: 'confirm', audience: 'devicebasedauth.org', cid, requester: cid, signature: gateSignature(candidate) };
      const req = await askGates(this, tx, { cred, subject, candidate }, asking, now);
      if (req.rate_limited) return { status: 'denied', code: 'gate_rate_limited' };
      if (req.outcome === 'deny') return { status: 'denied', code: refusalCode(req) };
      if (req.outcome === 'allow') {
        await charge(tx, { kind: 'confirm', amount: isLedgerOnly(cred.aud) ? 0 : price('confirm'), aggregate: true }, now);
        await tx.delete(requestKey(req.id));
        const gates = howPassed(req);
        cred.confirmed_at = now; cred.confirmed_until = now + cred.confirm.every_s * 1000; cred.confirmed_by_timeout = !!req.by_timeout;
        // Organisation requirements (VX7) are checked now, so offline verifiers may trust them until
        // exp; confirmed_orgs marks a device that may hold such a confirmation, for offboarding.
        const orgs = await this.orgsHold(tx, cred, now);
        if (orgs) cred.confirmed_orgs = true;
        await tx.put(`cred:${cid}`, cred);
        await this.audit(tx, now, req.by_timeout ? 'credential.confirmed_by_timeout' : 'credential.confirmed', { cid, until: cred.confirmed_until });
        return { status: 'confirmed', charged: isLedgerOnly(cred.aud) ? 0 : price('confirm'), claims: { sub: cred.device_id, aud: cred.aud, cid, cnf: { jkt: cred.jkt }, iat: Math.floor(now / 1000), exp: Math.floor(cred.confirmed_until / 1000), gates, by_timeout: !!req.by_timeout, ...(orgs ? { orgs: true } : {}) } };
      }
      return waitingFor(this.env, account, tx, req, now);
    });
    await sendAsked(this, account, asking, now);
    return result;
  }

  /** "Stop trusting this device now": end a credential's confirmation (online audiences at once). */
  async op_unconfirm_credential({ cid }, now) {
    return this.tx(async tx => {
      const cred = await tx.get(`cred:${cid}`);
      assert(cred, 'not_found', 'Credential not found', 404);
      assert(cred.confirm, 'no_confirmation', 'This credential does not need confirmation; revoke it instead', 409);
      cred.confirmed_until = Math.min(cred.confirmed_until ?? 0, now);
      await tx.put(`cred:${cid}`, cred);
      await this.audit(tx, now, 'credential.unconfirmed', { cid });
      return { cid, confirmed_until: cred.confirmed_until, note: 'Online checks refuse it now; offline verifiers accept its last confirmation until it expires. Revoke the credential to stop those too.' };
    });
  }

  // ---- The dashboard's own sign-in gate (done/additional_gates.md §5.2) -----------------

  async op_dashboard_status({ session, addr = null }, now) {
    const dashboard_net = await this.dashboardNet(this.storage, session, addr, now);
    return { dashboard: await dashboardState(this.storage, session, now), recovery_codes_left: ((await this.storage.get('recovery'))?.hashes?.length ?? 0),
      address: addr, ...(dashboard_net ? { dashboard_net, dashboard_net_denials: await this.dashboardDenials() } : {}) };
  }

  /**
   * Confirm a dashboard session through its gates: open or read the request; once it passes, the
   * session is confirmed until it ends (at most CONFIRMED_SESSION_MS). `answer` is this page's own
   * answer for a deny-on-timeout entry ({ entry, gate, proof: { totp | webauthn } }): a locked
   * session may answer only its own request, and only with a factor.
   */
  async op_dashboard_confirm({ account, session, device_id = null, device_name = null, answer = null }, now) {
    let asking = newAsking();
    const result = await this.tx(async tx => {
      asking = newAsking();
      const settings = (await tx.get('signin_gates')) || {};
      if (!settings.dashboard) return { status: 'confirmed' };
      const candidate = { gates: settings.dashboard, fail_open: true };
      const subject = { purpose: 'dashboard', action: 'dashboard', audience: 'devicebasedauth.org', requester: session, signature: gateSignature(candidate) };
      const req = await askGates(this, tx, { cred: { device_id, device: { name: device_name } }, subject, candidate, rateKey: session }, asking, now);
      if (req.rate_limited) return { status: 'denied', code: 'gate_rate_limited' };
      if (answer && !req.outcome) {
        const gate = await tx.get(gateKey(answer.gate));
        assert(gate && FACTOR_KINDS.includes(gate.kind), 'not_a_gate', 'A locked session answers only with an authenticator code or a security key', 403);
        await answerRequest(tx, req, { entry: answer.entry, gate: answer.gate, decision: 'allow', answerer: { kind: 'owner', device_id }, proof: answer.proof }, now, { env: this.env, account, failures: this.factorFailures });
        await this.audit(tx, now, 'gate.approved', { id: req.id, gate: answer.gate, purpose: 'dashboard' });
      }
      if (req.outcome === 'deny') return { status: 'denied', code: refusalCode(req) };
      if (req.outcome === 'allow') {
        await tx.delete(requestKey(req.id));
        await tx.put(`dashsess:${session}`, { confirmed_at: now, until: now + CONFIRMED_SESSION_MS, by: howPassed(req) });
        await this.audit(tx, now, 'dashboard.confirmed', { session_kind: session.split(':')[0], by: howPassed(req) });
        await this.scheduleWake(tx, now + CONFIRMED_SESSION_MS);
        return { status: 'confirmed' };
      }
      return waitingFor(this.env, account, tx, req, now, { here: true });
    });
    await sendAsked(this, account, asking, now);
    return result;
  }

  /** Make 10 new one-time recovery codes (shown once; stored hashed). Old ones stop working. */
  async op_recovery_codes(_args, now) {
    const codes = Array.from({ length: 10 }, () => randomId('x', 12).slice(2).replace(/(.{4})(?=.)/g, '$1-'));
    await this.tx(async tx => {
      await tx.put('recovery', { hashes: await Promise.all(codes.map(recoveryHash)), created_at: now });
      await this.audit(tx, now, 'recovery_codes.created', {});
    });
    await this.alert({ title: 'New recovery codes', body: 'New recovery codes were made for your account; the old ones no longer work. If that was not you, sign in and check your account.', path: '#gates', tag: 'recovery-codes' }, now);
    return { codes, created_at: now };
  }

  /** Pass the dashboard gate with a recovery code (once per code), announced to every browser. */
  async op_dashboard_recover({ session, code, addr = null }, now) {
    let passed = false;
    const left = await this.tx(async tx => {
      passed = false;
      const recovery = await tx.get('recovery');
      const hash = await recoveryHash(code);
      const i = recovery?.hashes?.indexOf(hash) ?? -1;
      assert(i >= 0, 'invalid_recovery_code', 'That recovery code is not valid (or was used already)', 403);
      recovery.hashes.splice(i, 1);
      await tx.put('recovery', recovery);
      await tx.put(`dashsess:${session}`, { confirmed_at: now, until: now + CONFIRMED_SESSION_MS, by: [{ kind: 'recovery_code', by: 'answer' }] });
      await this.audit(tx, now, 'recovery_code.used', { session_kind: session.split(':')[0], left: recovery.hashes.length });
      // From outside the dashboard's network rule the code also lets this one session in, for an hour.
      if (await this.dashboardNet(tx, session, addr, now) === 'denied') {
        passed = true;
        await tx.put(`dashnet:${session}`, { at: now, until: now + DASHBOARD_NET_PASS_MS, address: addr });
        await this.audit(tx, now, 'dashboard.net_recovered', { address: addr });
      }
      await this.scheduleWake(tx, now + CONFIRMED_SESSION_MS);
      return recovery.hashes.length;
    });
    const where = passed ? `, from ${addr ?? 'an unknown address'} outside the networks your dashboard allows,` : '';
    await this.alert({ title: 'A recovery code was used', body: `Someone opened your dashboard${where} with a recovery code (${left} left). If that was not you, revoke everything and change your sign-in.`, path: '#gates', tag: `recovery-used-${now}` }, now);
    return { status: 'confirmed', recovery_codes_left: left, ...(passed ? { dashboard_net: 'pass', pass_until: now + DASHBOARD_NET_PASS_MS } : {}) };
  }

  // ---- OpenID Connect authorization codes ------------------------------------

  async op_put_code({ id, code }, now) {
    await this.storage.put(`code:${id}`, { ...code, created_at: now });
    const alarm = await this.storage.getAlarm();
    if (!alarm || alarm > now + 10 * MINUTE) await this.storage.setAlarm(now + 10 * MINUTE);
    return { ok: true };
  }

  async op_take_code({ id }, now) {
    return this.tx(async tx => {
      const code = await tx.get(`code:${id}`);
      assert(code && code.expires_at > now && !code.used_at, 'invalid_grant', 'Authorization code is invalid or expired', 400);
      // Revoking a device ends the sign-in it was in the middle of.
      if (code.cid) assert(!(await tx.get(`cred:${code.cid}`))?.revoked_at, 'invalid_grant', 'The device that signed in was revoked', 400);
      code.used_at = now; await tx.put(`code:${id}`, code);
      return code;
    });
  }
}

/** Hash a recovery code as typed (case and dashes ignored). */
/** The stored form of a recovery code (any case, with or without dashes). */
export async function recoveryHash(code) {
  const normalized = String(code ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  return b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`dba-recovery\n${normalized}`))));
}

/** The settings after a change; each net key replaces its own rule, and one left out keeps it. */
function mergedSettings(current, settings) {
  const merged = { ...current, ...settings, audiences: settings.audiences ?? current.audiences ?? {} };
  if (settings.net) merged.net = { default: null, audiences: {}, dashboard: null, ...current.net, ...settings.net };
  return merged;
}

/**
 * The entries a change loosens that must approve it, at most three. An entry none of whose gates
 * can answer any more could never approve, so it does not hold the change up: a removed circle
 * (which no longer gates sign-in either), or a gate deleted before deleting a named gate was
 * refused (^deleted-gate-lockout).
 */
async function heldLoosening(tx, current, merged) {
  const changed = [...looseningEntries(current, merged), ...netLoosening(current, merged)].filter((e, i, all) => all.findIndex(x => JSON.stringify(x) === JSON.stringify(e)) === i);
  const usable = await loadGates(tx, changed.flatMap(e => e.any));
  return changed.filter(e => e.any.some(id => gateActive(usable.get(id)))).slice(0, 3);
}

/** A rule may name only the account's own live address lists. */
async function requireLiveLists(tx, { net }) {
  const rules = [net?.default, net?.dashboard, ...Object.values(net?.audiences || {})];
  for (const l of rules.flatMap(rule => rule?.client.addresses?.lists || [])) {
    const meta = await tx.get(`adl:${l.id}`);
    assert(meta && !meta.deleted_at, 'unknown_address_list', `Address list ${l.id} is not one of this account's lists`, 400);
  }
}

async function requireUsableGates(tx, current, merged) {
  const named = [merged.default, merged.dashboard, ...Object.values(merged.audiences)].filter(Boolean).flatMap(entries => entries.flatMap(e => e.any));
  const gates = await loadGates(tx, named);
  // Each gate the change adds must be live; one the settings already named may have gone since,
  // and keeping it is no reason to refuse an unrelated change (it still approves nothing).
  const before = new Set(signInGateLists(current).flatMap(([, entries]) => entries.flatMap(e => e.any)));
  for (const id of new Set(named)) assert(before.has(id) || gateActive(gates.get(id)), 'unknown_gate', `Gate ${id} does not exist or is not set up yet`, 400);
  for (const [id, gate] of gates) {
    if (before.has(id) || !gate.owner_votes) continue;
    assert(canMeet(gate, gate.members.filter(m => m.approval_announced !== false), true), 'circle_not_ready', `Your own vote does not count for a sign-in, and the others in circle ${id} cannot meet its rule alone`, 409);
  }
  // A group gate in the dashboard's own gate would lock the owner out when the team is away
  // (todo/group_gate.md decision 6).
  assert(!merged.dashboard?.some(e => e.any.some(id => gates.get(id)?.kind === 'group')), 'invalid_gates', 'A group gate cannot guard your own dashboard sign-in', 400);
}

/** The sign-in network rule for a site: its own, else the default (null when neither is set). */
function signInNet(settings, client_id) {
  const audiences = settings.net?.audiences || {};
  return Object.hasOwn(audiences, client_id) ? audiences[client_id] : settings.net?.default ?? null;
}

/** The sign-in network rule for a site; null names the default one. */
const ruleFor = (settings, site) => site === null ? settings.net?.default ?? null : signInNet(settings, site);

/**
 * Removing or changing a sign-in network rule loosens it unless the new one allows no more
 * addresses: each new CIDR inside an old one, no list or host name the old one did not name, and
 * DNSSEC still required if it was. Such a change waits for the gates that guard that sign-in (the
 * site's own list, else the default), like loosening the gates themselves.
 */
function netLoosening(current, merged) {
  const out = [];
  // The dashboard's own rule waits for the dashboard gate (none: the change applies at once).
  const before = current.net?.dashboard ?? null; const after = merged.net?.dashboard ?? null;
  if (before && !(after && ruleNarrower(after, before))) out.push(...(current.dashboard || []));
  const sites = new Set([null, ...Object.keys(current.net?.audiences || {})]);
  for (const site of sites) {
    const before = ruleFor(current, site);
    if (!before) continue;
    const after = ruleFor(merged, site);
    if (after && ruleNarrower(after, before)) continue;
    out.push(...((site === null ? current.default : current.audiences?.[site] ?? current.default) || []));
  }
  return out;
}

/** Does rule `a` allow no sign-in that `b` refuses: addresses as narrow, latency as strict (as low, as few samples)? */
function ruleNarrower(a, b) {
  const addresses = !b.client.addresses || (a.client.addresses && narrower(a.client.addresses, b.client.addresses));
  const lb = b.client.latency; const la = a.client.latency;
  return addresses && (!lb || (la && la.max_rtt_ms <= lb.max_rtt_ms && la.samples <= lb.samples));
}

/** Does address source `a` allow no address that `b` does not? */
function narrower(a, b) {
  const inside = c => (b.cidrs || []).some(o => cidrInside(c, o));
  const listIds = new Set((b.lists || []).map(l => l.id));
  const names = new Set(b.dns?.names || []);
  return (a.cidrs || []).every(inside) && (a.lists || []).every(l => listIds.has(l.id))
    && (a.dns?.names || []).every(n => names.has(n)) && (!a.dns || !b.dns?.dnssec || a.dns.dnssec === true);
}

/** The ids of the address lists any sign-in network rule names (they may not be changed while named). */
export function signInListIds(settings) {
  return new Set([settings?.net?.default, settings?.net?.dashboard, ...Object.values(settings?.net?.audiences || {})].flatMap(rule => (rule?.client.addresses?.lists || []).map(l => l.id)));
}

function cidrInside(inner, outer) {
  const [ia, ib] = inner.split('/'); const [, ob] = outer.split('/');
  return ipInCidr(ia, outer) && Number(ib) >= Number(ob) && ia.includes(':') === outer.includes(':');
}

