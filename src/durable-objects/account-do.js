import { assert, errorResponse } from '../utils/errors.js';
import { charge, readBalance, money } from './ledger.js';
import { tallyMeter, tallyAccount, refusalError, topupUrl } from './tally.js';
import { randomId } from '../utils/ids.js';
import { runVia, currentVia } from '../utils/request-context.js';
import { requestUntil } from './gate-requests.js';
import { PAGE, scheduleCompaction, spendWithin, dashboardState } from './account/shared.js';
import { ACCOUNT_OPERATIONS } from './account/operations.js';
import { AccountJoined } from './account/joined.js';
import { AccountJoinedEvents } from './account/joined-events.js';
import { AccountLocationHandoffs } from './account/location-handoffs.js';
import { AccountAppBudgets } from './account/app-budgets.js';
import { AccountKeys } from './account/keys.js';
import { AccountLeakedKeys } from './account/leaked-keys.js';
import { AccountCredentials } from './account/credentials.js';
import { AccountNotices } from './account/notices.js';
import { AccountAuthorize } from './account/authorize.js';
import { AccountGates } from './account/gates.js';
import { AccountGateDelivery } from './account/gate-delivery.js';
import { AccountSignIn } from './account/sign-in.js';
import { AccountReverify } from './account/reverify.js';
import { AccountAudienceDelegate } from './account/audience-delegate.js';
import { AccountAudienceTakeover, visibleTakeovers } from './account/audience-takeover.js';
import { AccountFirstPasskey, visibleFirstPasskey } from './account/first-passkey.js';
import { AccountGateUses } from './account/gate-uses.js';
import { AccountChangeRequests } from './account/change-requests.js';
import { AccountRecovery } from './account/recovery.js';
import { AccountEmailAddress } from './account/email-address.js';
import { AccountClerkLink } from './account/clerk-link.js';
import { AccountMovedSignIn } from './account/moved-sign-in.js';
import { anySignIn, linkedSignIns, opensFor } from './account/provider-sign-ins.js';
import { AccountCompaction } from './account/compaction.js';
import { AccountDormancy } from './account/dormancy.js';
import { AccountEvents, SECURITY_CHANGES } from './account/account-events.js';
import { AccountEmail, SECURITY_EMAIL_LEVELS } from './account/email.js';
import { AccountAddressLists } from './account/address-lists.js';
import { AccountNamedLists } from './account/named-lists.js';
import { AccountRoles } from './account/roles.js';
import { AccountCertificateAuthorities } from './account/certificate-authorities.js';
import { AccountDashboardNet } from './account/dashboard-net.js';
import { AccountExport } from './account/export.js';
import { AccountAddressCheck } from './account/address-check.js';
import { AccountRelayStatus } from './account/relay-status.js';
import { AccountLinks } from './account/links.js';
import { AccountLinkTokens } from './account/link-tokens.js';
import { AccountBrokerResponses } from './account/broker-responses.js';
import { AccountClaudeLinked } from './account/claude-linked.js';
import { AccountOperatorPayer } from './account/operator-payer.js';
import { AccountLinkEvents } from './account/link-events.js';
import { AccountTrustPolicies } from './account/trust-policies.js';
import { AccountHomeLinks } from './account/home-links.js';
import { AccountConnectors, AccountGateway } from './account/connectors.js';
import { AccountMcpTasks } from './account/mcp-tasks.js';
import { AccountOAuthClients } from './account/oauth-clients.js';
import { AccountIdentities } from './account/identities.js';
import { AccountMemberships } from './account/memberships.js';
import { AccountIdentitySignals } from './account/identity-signals.js';
import { AccountAssertionIssuers } from './account/assertion-issuers.js';
import { AccountGroupInvites } from './account/group-invites.js';
import { AccountCircleChanges } from './account/circle-changes.js';
import { AccountCircles } from './account/circles.js';
import { AccountServiceCircles } from './service-circles.js';
import { AccountCirclePolicyRead } from './account/circle-policy-read.js';
import { AccountProviderInstalls } from './account/provider-installs.js';
import { cleanEmailAddress } from '../services/email.js';
import { DAY, MINUTE } from '../utils/time.js';

export { sameStatusEntry } from './account/authorize.js';

const DECISION_RETENTION_MS = 90 * DAY;

/**
 * Budget guards the owner can change in the dashboard (master plan §5.4, §10). A stolen session or
 * a runaway script can issue at most max_issues_per_day credentials; a device stuck in a renewal
 * loop stops after max_renewals_per_credential_per_month (null: no cap). security_email chooses
 * which security emails the owner gets (account/email.js): all, sensitive events only, or none.
 */
const SETTINGS_DEFAULTS = Object.freeze({ max_issues_per_day: 500, max_renewals_per_credential_per_month: null, security_email: 'all', require_zdr: false });
export const SETTINGS_CHOICES = Object.freeze({ security_email: SECURITY_EMAIL_LEVELS });
export const SETTINGS_BOOLEANS = Object.freeze(['require_zdr']);
export const SETTINGS_LIMITS = Object.freeze({ max_issues_per_day: [1, 100000], max_renewals_per_credential_per_month: [1, 100000] });
const raisedLimits = (before, next) => Object.keys(SETTINGS_LIMITS).filter(name => before[name] !== null && (next[name] === null || next[name] > before[name]));
const lessEmail = (before, next) => SECURITY_EMAIL_LEVELS.indexOf(next.security_email) < SECURITY_EMAIL_LEVELS.indexOf(before.security_email);

/**
 * One Durable Object per account: balance and ledger, API keys, devices, credentials,
 * usage counters, step-up approvals, online decisions and the audit trail.
 * Its storage is the source of truth for revocation; status lists are published copies.
 * This file holds the entry points (fetch, alarm) and the account's balance, settings and lists;
 * the other operations live by area in ./account/ and are mixed in below.
 */
export class AccountDO {
  constructor(ctx, env) {
    this.ctx = ctx; this.storage = ctx.storage; this.env = env;
    this.proofs = new Map(); this.rates = new Map();
    // The seen-proof caches above start empty whenever this object starts (an eviction after idle,
    // a deploy, a move), so it cannot tell whether a proof made before it started was already used.
    // Until CLOCK_SKEW seconds after the start it asks for its own nonce in each proof (RFC 9449 §8;
    // account/credentials.js op_credential_status), which no earlier object could have seen.
    this.startedAt = Date.now(); this.dpopNonce = randomId('dpn', 22);
    // Credentials whose proofs from before the start were read back from the decision log
    // (account/authorize.js recallProofs): cid -> the read in flight or done.
    this.recalled = new Map();
    // New gate requests per (device, gate) in the last hour (in memory, like the request limit).
    this.gateRates = new Map();
    // Wrong TOTP codes and security-key answers per gate (in memory; a guessing limit).
    this.factorFailures = new Map();
    // When each vendor push was last polled ("<request>:<entry>:<gate>" -> ms), to space polls.
    this.vendorPolls = new Map();
    // Work that outlives the request (security notices). Tests await it with settle().
    this.inflight = new Set();
  }

  /** Run work after the response; a Durable Object stays alive while it is pending. */
  background(promise) {
    const tracked = promise.catch(() => {}).finally(() => this.inflight.delete(tracked));
    this.inflight.add(tracked);
    this.ctx.waitUntil?.(tracked);
  }

  async fetch(request) {
    try {
      const args = await request.json();
      const handler = this[`op_${args.op.replaceAll('-', '_')}`];
      assert(typeof handler === 'function', 'unknown_operation', 'Unknown account operation', 500);
      return Response.json(await runVia(request.headers.get('DBA-Via'), () => handler.call(this, args, args.now ?? Date.now())));
    } catch (error) { return errorResponse(error); }
  }

  /**
   * Run `fn` in a storage transaction. A charge the local tally lease cannot cover rolls the
   * transaction back with `error.lease`; the lease is then renewed from tally (outside any
   * transaction: it is a network call) and `fn` runs again. Refusals become 402 or 503.
   */
  async tx(fn) {
    let refused = null;
    for (let attempt = 0; ; attempt++) {
      try { return await this.storage.transaction(fn); } catch (error) {
        if (!error?.lease) throw error;
        if (refused || attempt >= 2) throw refusalError(refused || { code: 'allowance_exhausted', required_microdollars: error.lease.amount }, this.env, error.details);
        const renewed = await this.meter().ensure(error.lease.account, error.lease.amount);
        if (!renewed.ok) {
          // Run once more so work that treats no money as an outcome (softRefusal) can record it;
          // work that needs the money is refused on the next pass.
          refused = renewed; this.leaseRefusedUntil = Date.now() + 10_000;
          if (renewed.code === 'ledger_unavailable') throw refusalError(renewed, this.env, error.details);
        }
      }
    }
  }

  /**
   * For work that records "not paid" instead of failing (gate requests, group invites): true when
   * `error` means the account has no money for it. A short lease that tally has not refused yet is
   * not that: it is rethrown so AccountDO.tx renews the lease and runs the work again.
   */
  softRefusal(error) {
    if (error?.code !== 'insufficient_balance') return false;
    return !error.lease || (this.leaseRefusedUntil ?? 0) > Date.now();
  }

  /** tally's meter for this object (settlement and lease renewal); created once. */
  meter() { return (this.tallyMeter ||= tallyMeter(this.env, this.storage)); }

  /**
   * A funds check outside any transaction, before work that cannot be undone (a vendor call):
   * renews the lease if it does not cover `amount`, else refuses with 402 (or 503).
   */
  async op_require_funds({ amount }) { money(amount); await this.requireFunds(amount); return { ok: true }; }

  async requireFunds(amount, details = {}) {
    const account = await tallyAccount(this.storage);
    const refusal = { code: 'allowance_exhausted', required_microdollars: amount, available_microdollars: 0 };
    if (!account) throw refusalError(refusal, this.env, details);
    const renewed = await this.meter().ensure(account, amount);
    if (!renewed.ok) throw refusalError(renewed, this.env, details);
  }

  /** Record an audit entry. `security`: also push it to the owner's audiences (account-events.js). */
  async audit(tx, now, type, detail = {}, { security = SECURITY_CHANGES.has(type) } = {}) {
    const id = randomId('evt', 10);
    const via = currentVia();
    const entry = { id, type, at: now, ...detail, ...(via ? { via } : {}) };
    await tx.put(`audit:${new Date(now).toISOString()}:${id}`, entry);
    if (security) await this.queueAccountEvent(tx, now, { id, type, at: now });
    return entry;
  }

  async settings(tx) { return { ...SETTINGS_DEFAULTS, ...((await tx.get('settings')) || {}) }; }

  async op_get_settings() { return this.tx(tx => this.settings(tx)); }

  /**
   * Change settings (validated by the caller); audited, because raising a cap matters. Raising a
   * limit is emailed like other takeover-sensitive changes, and turning security emails down
   * sends one last email even when they are now off.
   */
  async op_update_settings({ changes }, now) {
    const { before, next } = await this.tx(async tx => {
      const before = await this.settings(tx);
      const next = { ...before, ...changes };
      await tx.put('settings', next);
      await this.audit(tx, now, 'settings.changed', { before, after: next }, { security: raisedLimits(before, next).length > 0 || lessEmail(before, next) });
      return { before, next };
    });
    const raised = raisedLimits(before, next);
    if (raised.length) await this.alert({ title: 'Budget limit raised', body: `Raised: ${raised.map(name => `${name.replaceAll('_', ' ')} ${before[name]} → ${next[name] ?? 'no cap'}`).join('; ')}.`, path: '#account', tag: `settings-${now}` }, now);
    if (lessEmail(before, next)) {
      await this.emailNow({ title: next.security_email === 'off' ? 'Security emails turned off' : 'Security emails reduced', body: next.security_email === 'off' ? 'Security emails for your account were turned off; this is the last one.' : 'From now on only takeover-sensitive events (credentials that can act on your account, API keys, enrollment tokens, gates, raised limits) are emailed; other issuances are not.', path: '#account' }, now, { always: true });
    }
    return next;
  }

  /**
   * Create the account on first sight; with `existing` (Clerk's webhook, and a provider's sign-in
   * that has not asked for an account) only one that is already there. `email` (the primary address
   * Clerk verified) is where security emails go: see noteProviderEmail in account/email-address.js.
   * With `ask_email` the answer's `email_wanted` says to read it from Clerk now.
   * `signup` ({ id, jkt }, from a paid sign-up: api/signup.js) binds a new account to the key that
   * signed up; it never attaches to an account that already exists. `link_sub` (a Clerk session or
   * webhook naming this account through `dba_account`) must be a Clerk user linked here
   * (account/clerk-link.js); otherwise nothing is created and the session is refused.
   */
  async op_init({ account, rate, session, email, signup, link_sub, addr, existing, ask_email }, now) {
    if (rate) await this.op_rate_limit(rate, now);
    const address = email === undefined ? undefined : cleanEmailAddress(email);
    const result = await this.tx(async tx => {
      let profile = await tx.get('profile');
      if (link_sub !== undefined) assert(opensFor(profile, link_sub), 'invalid_auth', 'This sign-in is not linked to that account', 401);
      const opening = !profile || profile.never_opened === true;
      if (opening && existing) return {};
      const dashboard = session ? await dashboardState(tx, session, now) : undefined;
      const dashboard_net = session ? await this.dashboardNet(tx, session, addr, now) : undefined;
      if (opening) { profile = { ...(profile?.linked_to ? { linked_to: profile.linked_to } : {}), account, created_at: now, ...(signup ? { created_via: 'signup', signup: { id: signup.id, jkt: signup.jkt }, terms_accepted_at: now, ...(signup.terms_version ? { terms_version: signup.terms_version } : {}) } : {}) }; await tx.put('profile', profile); }
      if (session) profile = await this.noteVisit(tx, profile, now);
      if (address !== undefined) profile = await this.noteProviderEmail(tx, profile, address, link_sub ?? account, now);
      const email_wanted = ask_email ? await this.wantsProviderEmail(tx, profile, opening, now) : false;
      return { ...profile, ...(opening ? { opened: true } : {}), dashboard, ...(dashboard_net ? { dashboard_net } : {}), ...(email_wanted ? { email_wanted } : {}) };
    });
    if (result.dashboard_net === 'denied') await this.noteDashboardDenial(addr, now);
    return result;
  }

  /**
   * Has this sign-up been paid (the webhook created the account bound to this key)? Reads only:
   * a device polling before the payment arrives must not create the account.
   */
  async op_signup_status({ id, jkt }) {
    const signup = (await this.storage.get('profile'))?.signup;
    return { paid: !!signup && signup.id === id && signup.jkt === jkt };
  }

  /** The account summary. `funds_check: true` (a pre-check before a charge) writes nothing. */
  async op_account({ funds_check = false }, now) {
    if (!funds_check && now - (this.balanceRefreshAt ?? -Infinity) >= MINUTE) {
      this.balanceRefresh ||= (async () => {
        const account = await tallyAccount(this.storage);
        if (account && (await this.meter().refresh(account)).ok) this.balanceRefreshAt = now;
      })().finally(() => { this.balanceRefresh = null; });
      await this.balanceRefresh;
    }
    return this.tx(async tx => {
      const profile = (await tx.get('profile')) || {};
      const state = await readBalance(tx, now, funds_check ? { flush: false } : undefined);
      return { account: profile.account, created_at: profile.created_at, topup_url: topupUrl(this.env), ...(state.pre_tally_balance_microdollars ? { pre_tally_balance_microdollars: state.pre_tally_balance_microdollars } : {}), security_email_address: profile.email ?? null, security_email_source: profile.email ? profile.email_source ?? 'clerk' : null, security_email_pending: profile.email_pending && profile.email_pending.expires_at > now ? profile.email_pending.address : null, created_via: profile.created_via ?? 'clerk', clerk_linked: linkedSignIns(profile).length > 0, google_or_github: anySignIn(profile), ...(profile.first_passkey ? { first_passkey: visibleFirstPasskey(profile.first_passkey) } : {}), ...(profile.takeovers ? { audience_takeovers: visibleTakeovers(profile.takeovers) } : {}), balance_microdollars: state.balance_microdollars, month: state.month, today: state.day };
    });
  }

  /**
   * One audience's online decisions, sign-ins and spend per month, newest first (this month plus
   * up to `months - 1` earlier ones). The caller checks that the account owns the audience.
   */
  async op_audience_usage({ audience, months = 12 }, now) {
    return this.tx(async tx => {
      const state = await readBalance(tx, now);
      const older = Math.min(months, 24) - 1;
      const earlier = older > 0 ? [...(await tx.list({ prefix: 'month:', reverse: true, limit: older })).values()] : [];
      const items = [state.month, ...earlier].map(m => {
        const usage = m.by_audience?.[audience] || { counts: {}, spent_microdollars: 0 };
        return { period: m.period, decisions: usage.counts.decision || 0, logins: (usage.counts.login || 0) + (usage.counts.login_timed || 0), spent_microdollars: usage.spent_microdollars };
      });
      return { audience, items };
    });
  }

  /** Local development only: forget seen proofs and start a new nonce epoch, as a restart would. */
  async op_dev_fresh_object(_args, now) {
    assert(this.env.ENVIRONMENT === 'local', 'not_found', 'Not found', 404);
    this.proofs = new Map(); this.recalled = new Map(); this.startedAt = now; this.dpopNonce = randomId('dpn', 22);
    return { fresh: true };
  }

  /**
   * Re-read the account's allowance from tally (after local development funding, or when a user
   * says they added money). Outside any transaction: it is a network call.
   */
  async op_tally_refresh(_args, now) {
    const account = await tallyAccount(this.storage);
    if (account) await this.meter().refresh(account);
    return { balance_microdollars: (await this.tx(tx => readBalance(tx, now, { flush: false }))).balance_microdollars };
  }

  async op_charge({ id, kind, amount, aggregate, detail, circle_read_budget, audience_budget }, now) {
    return this.tx(async tx => {
      // A device's monthly spending limit on circle reads, or on audience writes (staging,
      // done/staged_provisioning.md): counted on the credential's own record, so it ages out with it.
      const budget = circle_read_budget ?? audience_budget;
      if (budget) assert(Number.isSafeInteger(budget.limit_microdollars) && budget.limit_microdollars >= 0 && (circle_read_budget ? kind === 'read' && aggregate === true && !audience_budget : kind === 'audience'), 'invalid_budget', 'Invalid credential budget');
      const spend = budget ? await spendWithin(tx, budget, circle_read_budget ? 'circle_read_spend' : 'audience_spend', amount, now, circle_read_budget ? 'This device has reached its circle policy read limit for this month' : undefined) : null;
      const paid = await charge(tx, { id, kind, amount, aggregate, detail }, now);
      await spend?.(paid.charged);
      // A charge of its own (an audience change) leaves ledger and receipt rows to age out.
      if (!aggregate && !paid.duplicate) await scheduleCompaction(tx, now);
      return paid;
    });
  }

  /** Best-effort per-account request limit (in memory; no storage writes). */
  async op_rate_limit({ id = 'api', limit = 120, window_ms = MINUTE }, now) {
    const entry = this.rates.get(id);
    if (!entry || entry.reset <= now) { this.rates.set(id, { count: 1, reset: now + window_ms }); return { ok: true }; }
    entry.count += 1;
    assert(entry.count <= limit, 'rate_limited', 'Too many requests for this account', 429);
    return { ok: true };
  }

  async op_list({ prefix, cursor, limit = PAGE }) {
    assert(['ledger:', 'audit:'].includes(prefix), 'invalid_prefix', 'Unknown list');
    const rows = [...await this.storage.list({ prefix, reverse: true, limit: Math.min(limit, 200), ...(cursor ? { end: cursor } : {}) })];
    return { items: rows.map(([, v]) => v), next_cursor: rows.length === Math.min(limit, 200) ? rows.at(-1)[0] : null };
  }

  // ---- Alarms -------------------------------------------------------------------

  /** Make sure the alarm fires no later than `at`. */
  async alarmBy(at) {
    const current = await this.storage.getAlarm();
    if (!current || current > at) await this.storage.setAlarm(at);
  }

  async scheduleWake(tx, at) {
    const alarm = await tx.getAlarm();
    if (!alarm || alarm > at) await tx.setAlarm(at);
  }

  /** Run every kind of due work, then wake again for the earliest that is left. */
  async alarm() {
    const now = Date.now();
    const due = [];
    for (const work of ALARM_WORK) due.push(await work(this, now));
    const next = due.filter(t => t !== null && t !== undefined);
    // Other requests may queue work while an alarm awaits the network. Preserve their earlier
    // wake-up atomically, rather than overwriting it with this alarm's older work snapshot.
    if (next.length) await this.tx(tx => this.scheduleWake(tx, Math.min(...next)));
  }

  /**
   * Delete rows that are useless once their time is over (gate requests, authorization codes, …).
   * Returns when the first one still live ends, so none outlives it for long on an account that
   * has nothing else to do.
   */
  async pruneShortLived(now) {
    let first = null;
    for (const [prefix, until] of Object.entries(SHORT_LIVED)) for (const [key, value] of await this.storage.list({ prefix })) {
      const at = until(value);
      if (at === undefined) continue;
      if (at <= now) await this.storage.delete(key);
      else first = Math.min(first ?? Infinity, at);
    }
    return first === null ? null : Math.max(first, now + MINUTE);
  }

  /** Prune old decisions and usage windows: soon again when more are left, else daily while there is work. */
  async pruneRecords(now) {
    for (const [key, value] of await this.storage.list({ prefix: 'decision:', limit: 500 })) {
      if (value.at < now - DECISION_RETENTION_MS) await this.storage.delete(key);
    }
    const usage = await this.storage.list({ prefix: 'usage:', limit: 1000 });
    for (const key of usage.keys()) {
      const [, cid, , start] = key.split(':');
      const cred = await this.storage.get(`cred:${cid}`);
      if (!cred || (cred.exp * 1000 < now) || (Number(start) > 0 && Number(start) * 1000 < now - 31 * DAY)) await this.storage.delete(key);
    }
    if (usage.size === 1000) return now + MINUTE;
    const hasWork = (await this.storage.list({ prefix: 'decision:', limit: 1 })).size || (await this.storage.list({ prefix: 'outbox:', limit: 1 })).size;
    return hasWork ? now + DAY : null;
  }
}

const expiresAt = row => row.expires_at;
const heldUntil = row => row.until;
/**
 * Rows kept only until a time, by key prefix, and where each keeps it. Nothing writes `mcpsub:` since
 * 2026-12-25 (^mcp-events-withdraw); its last rows end a week later (^mcpsub-prune).
 */
const SHORT_LIVED = {
  // Only a connected app's one-off token has an end; other keys stay.
  'key:': expiresAt,
  'gatereq:': requestUntil, 'code:': expiresAt, 'dashsess:': heldUntil, 'dashnet:': heldUntil, 'emailrec:': heldUntil,
  'wljti:': expiresAt, 'jagjti:': expiresAt, 'mcpsub:': expiresAt, 'mcptask:': expiresAt, 'clinkstate:': expiresAt, 'lho:': expiresAt
};

/** The alarm's work, in order: each returns when it is next due (ms), or null. */
const ALARM_WORK = [
  (account, now) => account.pollPushes(now),
  (account, now) => account.compact(now),
  async (account, now) => (await account.deliverOutbox(now)).next_at,
  (account, now) => account.deliverEmail(now),
  (account, now) => account.publishDueLists(now),
  (account, now) => account.publishDueNamedLists(now),
  (account, now) => account.renewJoined(now),
  (account, now) => account.alertJoinedBalances(now),
  (account, now) => account.renewJoinedEvents(now),
  (account, now) => account.deliverConsent(now),
  (account, now) => account.deliverAccountEvents(now),
  (account, now) => account.checkAppBudgets(now),
  (account, now) => account.probeDueLinks(now),
  (account, now) => account.checkDueLinkedBilling(now),
  (account, now) => account.deliverLinkEvents(now),
  (account, now) => account.settleDueHolds(now),
  (account, now) => account.deliverCircleChanges(now),
  (account, now) => account.purgeCas(now),
  (account, now) => account.checkDormancy(now),
  (account, now) => account.startDueFirstPasskey(now),
  (account, now) => account.checkTakeovers(now),
  (account, now) => account.checkDelegates(now),
  // Settle what this account spent with tally (batched; failures keep their own backoff).
  async (account, now) => { const { next_at: at } = await account.meter().flush(); return at === null ? null : Math.max(at, now + 1000); },
  (account, now) => account.pruneShortLived(now),
  (account, now) => account.pruneRecords(now)
];

/**
 * The account's operations by area (./account/). Each group is a class whose methods run with
 * `this` bound to the AccountDO, as when they were written in one class: they are copied onto its
 * prototype so op_* dispatch, the alarm and tests find them on the object itself.
 */
const OPERATION_GROUPS = [AccountAppBudgets, AccountJoined, AccountJoinedEvents, AccountLocationHandoffs, AccountKeys, AccountLeakedKeys, AccountCredentials, AccountNotices, AccountAuthorize, AccountGates, AccountGateDelivery, AccountSignIn, AccountReverify, AccountFirstPasskey, AccountAudienceTakeover, AccountAudienceDelegate, AccountRecovery, AccountEmailAddress, AccountClerkLink, AccountMovedSignIn, AccountCompaction, AccountDormancy, AccountEmail, AccountEvents, AccountAddressLists, AccountNamedLists, AccountRoles, AccountExport, AccountAddressCheck, AccountRelayStatus, AccountLinks, AccountLinkTokens, AccountBrokerResponses, AccountClaudeLinked, AccountOperatorPayer, AccountLinkEvents, AccountTrustPolicies, AccountHomeLinks, AccountChangeRequests, AccountGateUses, AccountConnectors, AccountGateway, AccountMcpTasks, AccountOAuthClients, AccountIdentities, AccountMemberships, AccountIdentitySignals, AccountAssertionIssuers, AccountGroupInvites, AccountCircles, AccountCirclePolicyRead, AccountServiceCircles, AccountCircleChanges, AccountProviderInstalls, AccountCertificateAuthorities, AccountDashboardNet];
const operationsOf = cls => Object.getOwnPropertyNames(cls.prototype).filter(name => name.startsWith('op_')).map(name => name.slice(3).replaceAll('_', '-'));

/**
 * The op_* methods of AccountDO and each group, against their declared entries in
 * ./account/operations.js: an operation added, removed or moved without its declaration is
 * refused at load (and so by every test), instead of surfacing as an unknown_operation request.
 * @returns {string[]} the differences, empty when they agree
 */
export function operationDifferences(declared, classes) {
  const problems = [];
  const names = new Set(classes.map(cls => cls.name));
  for (const group of Object.keys(declared)) if (!names.has(group)) problems.push(`${group} is declared but is not an operation group`);
  for (const cls of classes) {
    const want = new Set(declared[cls.name] ?? []); const have = new Set(operationsOf(cls));
    if (!(cls.name in declared)) problems.push(`${cls.name} is not declared`);
    for (const op of have) if (!want.has(op)) problems.push(`${cls.name} defines ${op}, not declared for it`);
    for (const op of want) if (!have.has(op)) problems.push(`${cls.name} is declared with ${op}, which it does not define`);
  }
  return problems;
}

const undeclared = operationDifferences(ACCOUNT_OPERATIONS, [AccountDO, ...OPERATION_GROUPS]);
if (undeclared.length) throw new Error(`AccountDO operations differ from account/operations.js: ${undeclared.join('; ')}`);

for (const group of OPERATION_GROUPS) {
  for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(group.prototype))) {
    if (name === 'constructor') continue;
    // Two groups defining one name would silently replace a method; refuse to load instead.
    if (Object.hasOwn(AccountDO.prototype, name)) throw new Error(`AccountDO.${name} is defined twice`);
    Object.defineProperty(AccountDO.prototype, name, descriptor);
  }
}

