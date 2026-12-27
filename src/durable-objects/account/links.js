import { assert } from '../../utils/errors.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import { randomId } from '../../utils/ids.js';
import { charge } from '../ledger.js';
import { price as operationPrice } from '../../utils/pricing.js';
import { scheduleCompaction } from './shared.js';
import { linkAdapter, linkOffered } from '../../providers/links/index.js';
import { VendorError } from '../../providers/links/http.js';
import { sealProviderSecret, unsealProviderSecret } from '../../services/sealing.js';
import { BROKER_RESPONSE_TTL_MS, chooseLink, FAMILIES } from '../../services/broker.js';
import { withLinkEventPayment, linkEpoch } from './link-events.js';
import { mintWorkloadJwt, workloadIssuer, linkSubject, probeSubject, MAX_SUBJECT_BYTES } from '../../services/workload-issuer.js';
import { DAY, HOUR, HOUR_SECONDS, monthOf } from '../../utils/time.js';

const MAX_LINKS = 50;
const PROBE_INTERVAL_MS = 7 * DAY;
// A vendor token is handed out only while it has at least this long left.
const TOKEN_MARGIN_S = 60;
const linkKey = id => `lnk:${id}`;
// The AAD of a secret link's sealed secret: bound to the link, so it cannot be moved to another.
const linkSealScope = link => ({ provider: link.provider, instance: 'link', installationId: link.subject, kind: `lnk:${link.id}` });

/**
 * Provider links (task B17 VX2, todo/vendor_integrations.md §4): the account's links to its own
 * Google project, Azure tenant, Anthropic or OpenAI organization, each trusting DBA's workload
 * issuer for one exact subject. One state machine for every vendor:
 * verifying → live (exchange, a harmless call, and a negative probe passed) → needs_attention
 * (a later exchange or probe failed) or refused (a probe subject was accepted: the rule is too
 * broad). Vendor access tokens live only in this object's memory, never in storage.
 * Mixed into AccountDO (account-do.js): `this` is the account's object.
 */

/**
 * What a link cost this month in DBA's own fees (link_token and broker_fee, VX10 spend rows); the
 * vendor bills its own usage to the link owner's organization, which DBA does not see.
 */
function monthSpend(row, now) {
  const month = monthOf(now);
  if (row?.month !== month) return { month, microdollars: 0, calls: 0, link_token: 0, broker_fee: 0, link_call: 0 };
  return { month, microdollars: row.microdollars, calls: row.calls, link_token: row.link_token ?? 0, broker_fee: row.broker_fee ?? 0, link_call: row.link_call ?? 0 };
}

function requireLinkBudget(link, spend, price) {
  const cap = link.monthly_cap_microdollars;
  assert(cap == null || spend.microdollars + price <= cap, 'link_cap_reached', 'This link has reached its monthly DBA fee cap; raise the cap or wait for the next UTC month', 402, { link: link.id, cap_microdollars: cap, spent_microdollars: spend.microdollars, price_microdollars: price, month: spend.month });
}

/**
 * A device credential's monthly cap on DBA's broker fees (its grant's spend_usd_per_month; see
 * requireModelGrant in api/broker.js). The month's spend lives on the credential's own record, so it
 * ages out with it; the vendor's usage is the link owner's own bill and not counted.
 */
export function requireCredentialBudget(cred, cap, price, now) {
  assert(cred && !cred.revoked_at, 'revoked', 'Credential has been revoked', 401);
  const spent = cred.broker_spend?.month === monthOf(now) ? cred.broker_spend.microdollars : 0;
  assert(spent + price <= cap.limit_microdollars, 'credential_budget_reached', "This credential has reached its grant's monthly spending limit on devicebasedauth.org; wait for the next UTC month or ask the owner for a new credential", 402,
    { cid: cap.cid, limit_microdollars: cap.limit_microdollars, spent_microdollars: spent, price_microdollars: price, month: monthOf(now) });
  return spent;
}

function atLimit(link, spend) {
  return link.status === 'live' && link.monthly_cap_microdollars != null && spend.microdollars + Math.min(operationPrice('link_token'), operationPrice('broker_fee')) > link.monthly_cap_microdollars;
}

/** May the first Verify still bring target members? What a link acts as is fixed once it has worked. */
const takesTarget = link => !link.verified_at && link.status !== 'refused';

export class AccountLinks {
  linkTokens() { return (this.cachedLinkTokens ||= new Map()); }

  visibleLink(link, row, now = Date.now(), event) {
    const adapter = linkAdapter(link.provider);
    const setup = { issuer: workloadIssuer(this.env), subject: link.subject, audience: link.audience, alg: adapter.alg };
    const spend = monthSpend(row, now);
    const cap = link.monthly_cap_microdollars ?? null;
    // Budget status is derived, so a month rollover restores a healthy link without an alarm or
    // write. Vendor health stays stored separately: raising a cap never clears a refusal.
    const limitedByVendor = link.status === 'live' && link.vendor_limited_until > now;
    return { id: link.id, provider: link.provider, name: link.name, kinds: link.kinds, operations: link.operations, target: link.target, status: atLimit(link, spend) || limitedByVendor ? 'at_limit' : link.status, limit_reason: atLimit(link, spend) ? 'dba_fee_cap' : limitedByVendor ? 'vendor_429' : null, monthly_cap_microdollars: cap, spend_month: spend, created_at: link.created_at, verified_at: link.verified_at ?? null, probed_at: link.probed_at ?? null, probe_due_at: link.probe_due_at ?? null, last_error: link.last_error ?? null, setup: { ...setup, finish_with: takesTarget(link) ? adapter.lateTarget ?? [] : [], snippets: adapter.setupSnippets(link, setup) },
      ...(event ? { cost_microdollars: event.cost_microdollars, event_cost_microdollars: event.cost_microdollars, balance_microdollars: event.balance_microdollars } : {}) };
  }

  /** Notify only entry into the capped state, never a later free cap refusal. */
  async linkLimitEvent(tx, before, after, previousSpend, nextSpend, now) {
    if (!atLimit(after, nextSpend) || atLimit(before, previousSpend)) return null;
    return this.queueLinkEvent(tx, after, 'link_limited', { status: 'at_limit', reason: 'dba_fee_cap', month: nextSpend.month, cap_microdollars: after.monthly_cap_microdollars, spent_microdollars: nextSpend.microdollars }, now);
  }

  async op_list_links(_args, now = Date.now()) {
    const [rows, spend] = await Promise.all([this.storage.list({ prefix: 'lnk:' }), this.storage.list({ prefix: 'lspend:' })]);
    return { items: [...rows.values()].map(l => this.visibleLink(l, spend.get(`lspend:${l.id}`), now)) };
  }

  async op_get_link({ id }, now = Date.now()) {
    const link = await this.storage.get(linkKey(id));
    assert(link, 'not_found', 'Link not found', 404);
    return this.visibleLink(link, await this.storage.get(`lspend:${id}`), now);
  }

  /** Create a link (input cleaned by api/links.js), charging `price` (trust_change). */
  async op_create_link({ input, price }, now) {
    const adapter = linkAdapter(input.provider);
    const id = randomId('lnk');
    const subject = linkSubject((await this.storage.get('profile'))?.account ?? 'unknown', id);
    assert(new TextEncoder().encode(subject).length <= MAX_SUBJECT_BYTES, 'account_id_too_long', 'This account id is too long for a vendor subject (127 bytes)', 400);
    const link = { id, provider: input.provider, name: input.name, kinds: input.kinds, operations: input.operations, target: input.target, monthly_cap_microdollars: input.monthly_cap_microdollars ?? null, subject, audience: adapter.audience({ target: input.target, kinds: input.kinds }, this.env), status: 'verifying', created_at: now };
    if (adapter.secret) link.sealed_secret = await sealProviderSecret(this.env, linkSealScope(link), { secret: input.secret });
    const paid = await this.tx(async tx => {
      assert((await tx.list({ prefix: 'lnk:' })).size < MAX_LINKS, 'too_many_links', `An account can have at most ${MAX_LINKS} links`, 409);
      const paid = await charge(tx, { id: `link-${id}`, kind: 'trust_change', amount: price, detail: { link: id, provider: link.provider } }, now);
      await tx.put(linkKey(id), link);
      await this.audit(tx, now, 'link.created', { link: id, provider: link.provider, kinds: link.kinds, operations: link.operations, monthly_cap_microdollars: link.monthly_cap_microdollars });
      await scheduleCompaction(tx, now);
      return paid;
    });
    return { ...this.visibleLink(link, undefined, now), cost_microdollars: paid.charged, balance_microdollars: paid.balance_microdollars };
  }

  /** Change only the monthly DBA fee cap; the month's accumulated spend is never reset. */
  async op_update_link_cap({ id, cap, price }, now) {
    return this.tx(async tx => {
      const link = await tx.get(linkKey(id));
      assert(link, 'not_found', 'Link not found', 404);
      let paid = await charge(tx, { kind: 'trust_change', amount: price }, now);
      const next = { ...link, monthly_cap_microdollars: cap };
      await tx.put(linkKey(id), next);
      await this.audit(tx, now, 'link.cap_changed', { link: id, before: link.monthly_cap_microdollars ?? null, after: cap });
      await scheduleCompaction(tx, now);
      const spend = monthSpend(await tx.get(`lspend:${id}`), now);
      paid = withLinkEventPayment(paid, await this.linkLimitEvent(tx, link, next, spend, spend, now));
      return { ...this.visibleLink(next, spend, now), cost_microdollars: paid.charged, balance_microdollars: paid.balance_microdollars, ...(paid.event_cost_microdollars ? { event_cost_microdollars: paid.event_cost_microdollars } : {}) };
    });
  }

  /** Delete a link: minting stops at once; the vendor-side rule is the owner's to remove. */
  async op_delete_link({ id }, now) {
    await this.tx(async tx => {
      const link = await tx.get(linkKey(id));
      assert(link, 'not_found', 'Link not found', 404);
      await tx.delete([linkKey(id), `lspend:${id}`]);
      await this.audit(tx, now, 'link.deleted', { link: id, provider: link.provider });
    });
    for (const key of this.linkTokens().keys()) if (key.startsWith(`${id}:`)) this.linkTokens().delete(key);
    return { deleted: true, id };
  }

  /** Mint a workload JWT for `sub` and exchange it at the vendor. Throws VendorError. */
  async exchangeFor(link, sub, scope, now) {
    const adapter = linkAdapter(link.provider);
    // A secret link's "token" is the owner's sealed vendor secret (task B19 C5); it never leaves
    // the Worker: every operation is internal and called by POST /api/v1/links/:id/call.
    if (adapter.secret) return { access_token: (await unsealProviderSecret(this.env, linkSealScope(link), link.sealed_secret)).secret, expires_in: HOUR_SECONDS };
    const jwt = await mintWorkloadJwt(this.env, { sub, aud: link.audience, alg: adapter.alg, now });
    return adapter.exchange(jwt, link, { fetcher: vendorFetch(this.env), scope, now });
  }

  /**
   * The negative probe: a fresh random subject for the same rule target must be refused.
   * Returns 'refused' (good), 'accepted' (the rule is too broad) or 'inconclusive'.
   */
  async probe(link, now) {
    if (linkAdapter(link.provider).secret) return 'refused'; // no subject rule to be too broad
    const scope = linkAdapter(link.provider).operations[link.operations[0]]?.scope;
    try { await this.exchangeFor(link, probeSubject(), scope, now); return 'accepted'; }
    catch (error) {
      if (error instanceof VendorError && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)) return 'refused';
      return 'inconclusive';
    }
  }

  /** Save what a verification or probe found, if the link still exists. */
  async saveLink(id, changes, now, auditType, expectedEpoch) {
    return this.tx(async tx => {
      const link = await tx.get(linkKey(id));
      if (!link) return null;
      if (expectedEpoch !== undefined && (link.status !== 'live' || linkEpoch(link) !== expectedEpoch)) return null;
      const next = { ...link, ...changes };
      for (const [k, v] of Object.entries(changes)) if (v === undefined) delete next[k];
      let event = null;
      const failed = ['link.verify_failed', 'link.failed', 'link.broker_failed', 'link.refused'].includes(auditType);
      if (failed) {
        // Repeated checks of the same failure do not publish again. A newly unsafe rule is a
        // distinct security fact even when a previous exchange already needed attention.
        if (!link.failure_active || (next.status === 'refused' && link.status !== 'refused')) {
          event = await this.queueLinkEvent(tx, next, 'link_failed', { status: next.status, reason: next.status === 'refused' ? 'rule_too_broad' : auditType === 'link.failed' ? 'exchange_refused' : auditType === 'link.broker_failed' ? 'authorization_refused' : 'verification_failed' }, now);
        }
        next.failure_active = true;
      } else if (next.status === 'live' && auditType === 'link.verified') {
        delete next.failure_active;
        const spend = monthSpend(await tx.get(`lspend:${id}`), now);
        event = await this.linkLimitEvent(tx, link, next, spend, spend, now);
      }
      await tx.put(linkKey(id), next);
      if (auditType) await this.audit(tx, now, auditType, { link: id, provider: link.provider, status: next.status, ...(next.last_error ? { error: next.last_error.code } : {}) });
      if (next.probe_due_at) await this.scheduleWake(tx, next.probe_due_at);
      return { link: next, event };
    });
  }

  /** A link and its provider's adapter, refused while that provider is turned off. */
  async enabledLink(id) {
    const link = await this.storage.get(linkKey(id));
    assert(link, 'not_found', 'Link not found', 404);
    const adapter = linkAdapter(link.provider);
    assert(linkOffered(this.env, adapter), 'provider_disabled', `${link.provider} links are not enabled yet (flag ${adapter.flag})`, 503);
    return { link, adapter };
  }

  /**
   * A link that is ready to be verified, with the target members that the vendor's setup produced
   * (`late`) saved first. Those are taken only until the link has worked: what a verified link acts
   * as never changes, so another rule means another link.
   */
  async readyLink(id, late, now) {
    const { link: found, adapter } = await this.enabledLink(id);
    assert(found.status !== 'refused', 'link_refused', 'This link was refused because its rule also accepted another subject; delete it and create a new one with an exact-subject rule', 409);
    assert(late === undefined || adapter.finishTarget, 'invalid_link', `${found.provider} links take no target when verified`);
    const link = late === undefined ? found : await this.tx(async tx => {
      const current = await tx.get(linkKey(id));
      assert(current, 'not_found', 'Link not found', 404);
      assert(takesTarget(current), 'link_already_verified', 'This link has already been verified, and what it acts as cannot change; create another link', 409);
      const next = { ...current, target: adapter.finishTarget(current.target, late) };
      await tx.put(linkKey(id), next);
      await this.audit(tx, now, 'link.target_set', { link: id, provider: next.provider, status: next.status });
      return next;
    });
    const missing = (adapter.lateTarget ?? []).filter(name => !link.target[name]);
    assert(!missing.length, 'link_setup_incomplete', `Set this link up at ${link.provider} first, then verify it with target.${missing.join(', target.')}`, 409, { missing });
    return { link, adapter };
  }

  /**
   * Verify a link: exchange for its own subject, make the adapter's harmless call, then run the
   * negative probe. Free (bounded operator cost); rate-limited by the caller's request limit.
   */
  async op_verify_link({ id, target }, now) {
    const { link, adapter } = await this.readyLink(id, target, now);
    const scope = adapter.operations[link.operations[0]]?.scope;
    const answer = async (saved, outcome) => ({ ...this.visibleLink(saved?.link ?? link, await this.storage.get(`lspend:${id}`), now, saved?.event), ...outcome });
    let token;
    try {
      token = await this.exchangeFor(link, link.subject, scope, now);
      await adapter.verifyCall(token, link, { fetcher: vendorFetch(this.env), now });
    } catch (error) {
      if (!(error instanceof VendorError)) throw error;
      const waiting = !link.verified_at && link.status === 'verifying' && adapter.retryable?.(error) && now - link.created_at < adapter.retryWindowMs;
      const last_error = { code: waiting ? 'propagating' : `${link.provider}_${error.status || 'unreachable'}`, message: error.message, at: now };
      const saved = await this.saveLink(id, { status: link.status === 'live' ? 'needs_attention' : 'verifying', last_error }, now, waiting ? null : 'link.verify_failed');
      return answer(saved, { verified: false, ...(waiting ? { retry_after_s: 60 } : {}) });
    }
    const outcome = await this.probe(link, now);
    if (outcome === 'accepted') {
      const saved = await this.saveLink(id, { status: 'refused', probed_at: now, probe_due_at: undefined, last_error: { code: 'rule_too_broad', message: 'The vendor also accepted a random subject: make the rule match exactly this link\'s subject', at: now } }, now, 'link.refused');
      return answer(saved, { verified: false });
    }
    if (outcome === 'inconclusive') {
      const saved = await this.saveLink(id, { last_error: { code: 'probe_inconclusive', message: 'The negative probe could not reach the vendor; try again', at: now } }, now, null);
      return answer(saved, { verified: false, retry_after_s: 60 });
    }
    // The target goes in with the result: only the one just checked goes live, whatever was set meanwhile.
    const saved = await this.saveLink(id, { status: 'live', target: link.target, token_epoch: randomId('lte', 16), vendor_limited_until: undefined, verified_at: now, probed_at: now, probe_due_at: adapter.probePolicy.weekly ? now + PROBE_INTERVAL_MS : undefined, last_error: undefined }, now, 'link.verified');
    if (saved) this.linkTokens().set(`${id}:${scope ?? ''}`, { access_token: token.access_token, until: now + token.expires_in * 1000, token_epoch: linkEpoch(saved.link) });
    return answer(saved, { verified: true });
  }

  /**
   * The model broker's payer (VX10): the link asked for, or the account's only live link serving
   * the family, and its vendor token for the family's operation, charged `price` as broker_fee.
   * When a device grant pins `limits.links`, only matching grants contribute allowed links and
   * monthly spend caps for the chosen link.
   */
  async op_broker_token({ family, link, price, credential_cap }, now) {
    let allowedLinks = null;
    if (credential_cap?.grants && !credential_cap.grants.some(g => g.links === null)) {
      allowedLinks = [...new Set(credential_cap.grants.flatMap(g => g.links))];
    }
    const chosen = chooseLink(family, (await this.op_list_links({}, now)).items, link, allowedLinks);
    let cap = credential_cap;
    if (credential_cap?.grants) {
      const matching = credential_cap.grants.filter(g => g.links === null || g.links.includes(chosen.id));
      assert(matching.length, 'link_not_granted', 'This credential may not use that provider link; its matching grant restricts limits.links', 403);
      cap = matching.some(g => g.limit_microdollars === null)
        ? null
        : { cid: credential_cap.cid, limit_microdollars: Math.max(...matching.map(g => g.limit_microdollars)) };
    }
    if (cap) requireCredentialBudget(await this.storage.get(`cred:${cap.cid}`), cap, price, now);
    const answer = await this.op_link_token({ id: chosen.id, operation: FAMILIES[family].routes[chosen.provider].operation, price, kind: 'broker_fee', credential_cap: cap }, now);
    return { ...answer, provider: chosen.provider, target: chosen.target };
  }

  /**
   * Background responses (VX10, OpenAI's `background: true`): which link and model made a
   * response the vendor keeps, so retrieving, cancelling and deleting it use the same link and the
   * same model grant. Kept as long as OpenAI keeps the response (30 days); each save drops at most
   * one expired record, so the writes per call stay bounded.
   */
  async op_broker_response_save({ id, family, link, model }, now) {
    for (const [key, row] of await this.storage.list({ prefix: 'brsp:', limit: 50 })) {
      if (row.created_at + BROKER_RESPONSE_TTL_MS <= now) { await this.storage.delete(key); break; }
    }
    await this.storage.put(`brsp:${id}`, { family, link, model, created_at: now });
    return { saved: true };
  }

  async op_broker_response_get({ id }, now) {
    const row = await this.storage.get(`brsp:${id}`);
    assert(row && row.created_at + BROKER_RESPONSE_TTL_MS > now, 'response_not_found', 'No background response with that id was made through this account', 404);
    return row;
  }

  async op_broker_response_forget({ id }) {
    await this.storage.delete(`brsp:${id}`);
    return { forgotten: true };
  }

  /**
   * The link token service: a vendor access token for one operation the link allows, minted,
   * exchanged and cached for the token's lifetime. Charges `price` (link_token) on success only.
   */
  async op_link_token({ id, operation, price, kind = 'link_token', credential_cap }, now) {
    // kind link_call: the Worker makes the call itself (api/links.js), so internal operations are
    // allowed and the secret stays inside devicebasedauth.org.
    const { link, adapter } = await this.enabledLink(id);
    assert(link.status === 'live', 'link_not_live', `This link is ${link.status}; verify it first (POST /api/v1/links/${id}/verify)`, 409, { status: link.status });
    assert(link.operations.includes(operation), 'operation_not_allowed', `This link allows only: ${link.operations.join(', ')}`, 403);
    assert(kind === 'link_call' ? Boolean(adapter.call) : !adapter.operations[operation].internal, 'operation_not_handed_out', `devicebasedauth.org uses ${operation} tokens itself and never hands them out`, 403);
    requireLinkBudget(link, monthSpend(await this.storage.get(`lspend:${id}`), now), price);
    await this.requireFunds(price, { price_microdollars: price });
    const scope = adapter.operations[operation].scope;
    const cacheKey = `${id}:${scope ?? ''}`;
    let cached = this.linkTokens().get(cacheKey);
    if (!cached || cached.until - TOKEN_MARGIN_S * 1000 <= now || cached.token_epoch !== linkEpoch(link)) {
      let token;
      try { token = await this.exchangeFor(link, link.subject, scope, now); }
      catch (error) {
        if (!(error instanceof VendorError)) throw error;
        const saved = await this.saveLink(id, { status: 'needs_attention', last_error: { code: `${link.provider}_${error.status || 'unreachable'}`, message: error.message, at: now } }, now, 'link.failed');
        await this.alert({ title: 'A provider link stopped working', body: `Your ${link.provider} link "${link.name}" was refused by ${link.provider}; sites using it get errors until you fix and verify it.`, path: '#links', tag: `link-${id}` }, now);
        assert(false, 'link_exchange_failed', `${link.provider} refused the exchange; the link needs attention`, 502, { provider: link.provider, vendor_status: error.status,
          ...(saved?.event ? { cost_microdollars: saved.event.cost_microdollars, event_cost_microdollars: saved.event.cost_microdollars, balance_microdollars: saved.event.balance_microdollars } : {}) });
      }
      cached = { access_token: token.access_token, until: now + token.expires_in * 1000, token_epoch: linkEpoch(link) };
      this.linkTokens().set(cacheKey, cached);
    }
    const paid = await this.tx(async tx => {
      // Exchange awaits the vendor: deletion, a failed probe, a cap edit or another charge may
      // have happened in the meantime. Recheck before releasing the token or charging anything.
      const current = await tx.get(linkKey(id));
      assert(current, 'not_found', 'Link not found', 404);
      assert(current.status === 'live', 'link_not_live', `This link is ${current.status}; verify it first`, 409, { status: current.status });
      assert(linkEpoch(current) === linkEpoch(link), 'link_changed', 'This link was verified again during exchange; retry with its current token', 409);
      const so = monthSpend(await tx.get(`lspend:${id}`), now);
      requireLinkBudget(current, so, price);
      // Concurrent calls by one capped credential cannot overspend: checked again with the charge.
      const cred = credential_cap ? await tx.get(`cred:${credential_cap.cid}`) : null;
      const credSpent = credential_cap ? requireCredentialBudget(cred, credential_cap, price, now) : 0;
      const charged = await charge(tx, { kind, amount: price, aggregate: true }, now);
      if (cred) await tx.put(`cred:${credential_cap.cid}`, { ...cred, broker_spend: { month: monthOf(now), microdollars: credSpent + charged.charged } });
      const spent = { ...so, microdollars: so.microdollars + charged.charged, calls: so.calls + 1, [kind]: so[kind] + 1 };
      await tx.put(`lspend:${id}`, spent);
      return withLinkEventPayment(charged, await this.linkLimitEvent(tx, current, current, so, spent, now));
    });
    return { access_token: cached.access_token, token_type: 'Bearer', expires_in: Math.floor((cached.until - now) / 1000), provider: link.provider, operation, link: id, cost_microdollars: paid.charged, balance_microdollars: paid.balance_microdollars,
      ...(kind === 'broker_fee' ? { token_epoch: linkEpoch(link), vendor_limited_until: link.vendor_limited_until ?? null } : {}),
      ...(kind === 'link_call' ? { target: link.target } : {}),
      ...(paid.event_cost_microdollars ? { event_cost_microdollars: paid.event_cost_microdollars } : {}) };
  }

  /**
   * A token acting as one Workspace user through a live `workspace` link (domain-wide delegation,
   * todo/google_integration.md §7.3), for DBA's own use only (Gmail watches, membership checks):
   * `user` must be in the link's domains and `scopes` among its delegated scopes. Free here; the
   * feature using it charges its own price. Tokens live in memory only, per user and scopes. A
   * refused exchange marks the link as needing attention; a refused delegation (one user, or the
   * super admin's grant) answers 403 `delegation_refused` and leaves the link as it is.
   */
  async op_delegated_token({ id, user, scopes }, now) {
    const link = await this.storage.get(linkKey(id));
    assert(link, 'not_found', 'Link not found', 404);
    const adapter = linkAdapter(link.provider);
    assert(link.status === 'live', 'link_not_live', `This link is ${link.status}; verify it first`, 409, { status: link.status });
    assert(link.kinds.includes('workspace') && typeof adapter.delegate === 'function', 'operation_not_allowed', 'This is not a workspace link', 403);
    const email = String(user ?? '').toLowerCase();
    assert(/^[^@\s]{1,64}@[^@\s]{1,253}$/.test(email) && link.target.domains.includes(email.split('@')[1]), 'mailbox_not_in_link', `This link reaches only users in ${link.target.domains.join(', ')}`, 403);
    const wanted = [...new Set(scopes ?? [])].sort();
    assert(wanted.length && wanted.every(sc => link.target.delegated_scopes.includes(sc)), 'scope_not_delegated', `This link holds only: ${link.target.delegated_scopes.join(', ')}`, 403);
    const key = `${id}:dlg:${email}:${wanted.join(' ')}`;
    const fresh = t => t && t.until - TOKEN_MARGIN_S * 1000 > now && t.token_epoch === linkEpoch(link);
    const cached = this.linkTokens().get(key);
    if (fresh(cached)) return { access_token: cached.access_token, expires_in: Math.floor((cached.until - now) / 1000), user: email };
    const federated = await this.linkOwnToken(link, adapter.operations.workspace.scope, now);
    let token;
    try { token = await adapter.delegate(federated, link, { user: email, scopes: wanted, fetcher: vendorFetch(this.env), now }); }
    catch (error) {
      if (!(error instanceof VendorError)) throw error;
      assert(false, 'delegation_refused', `Google refused to act as ${email}: check the domain-wide delegation grant and that the user exists`, error.status >= 500 || error.status === 0 ? 502 : 403, { vendor_status: error.status, vendor_code: error.vendorCode });
    }
    this.linkTokens().set(key, { access_token: token.access_token, until: now + token.expires_in * 1000, token_epoch: linkEpoch(link) });
    return { access_token: token.access_token, expires_in: token.expires_in, user: email };
  }

  /**
   * The link's own token for `scope`, cached in memory like link tokens. A refused exchange marks
   * the link as needing attention and answers 502 link_exchange_failed.
   */
  async linkOwnToken(link, scope, now) {
    const key = `${link.id}:${scope}`;
    const cached = this.linkTokens().get(key);
    if (cached && cached.until - TOKEN_MARGIN_S * 1000 > now && cached.token_epoch === linkEpoch(link)) return cached;
    try {
      const token = await this.exchangeFor(link, link.subject, scope, now);
      const fresh = { access_token: token.access_token, until: now + token.expires_in * 1000, token_epoch: linkEpoch(link) };
      this.linkTokens().set(key, fresh);
      return fresh;
    } catch (error) {
      if (!(error instanceof VendorError)) throw error;
      await this.saveLink(link.id, { status: 'needs_attention', last_error: { code: `${link.provider}_${error.status || 'unreachable'}`, message: error.message, at: now } }, now, 'link.failed');
      assert(false, 'link_exchange_failed', `${link.provider} refused the exchange; the link needs attention`, 502, { provider: link.provider, vendor_status: error.status });
    }
  }

  /**
   * An app-only Graph token through a live Azure `graph` link, for DBA's own use only (Entra group
   * sync, directory-entra.js). Free here; the feature charges its own price.
   */
  async op_app_token({ id }, now) {
    const link = await this.storage.get(linkKey(id));
    assert(link, 'not_found', 'Link not found', 404);
    assert(link.status === 'live', 'link_not_live', `This link is ${link.status}; verify it first`, 409, { status: link.status });
    assert(link.provider === 'microsoft' && link.kinds.includes('graph'), 'operation_not_allowed', 'This is not an Azure graph link', 403);
    const token = await this.linkOwnToken(link, linkAdapter(link.provider).operations.graph.scope, now);
    return { access_token: token.access_token, expires_in: Math.floor((token.until - now) / 1000) };
  }

  /** Alarm: run weekly negative probes that are due. Returns the next due time, or null. */
  async probeDueLinks(now) {
    let next = null;
    for (const link of (await this.storage.list({ prefix: 'lnk:' })).values()) {
      if (!link.probe_due_at || link.status !== 'live') continue;
      if (link.probe_due_at > now) { next = Math.min(next ?? Infinity, link.probe_due_at); continue; }
      const outcome = await this.probe(link, now);
      if (outcome === 'accepted') {
        await this.saveLink(link.id, { status: 'refused', probed_at: now, probe_due_at: undefined, last_error: { code: 'rule_too_broad', message: 'The weekly probe found that the vendor also accepts a random subject', at: now } }, now, 'link.refused');
        for (const key of this.linkTokens().keys()) if (key.startsWith(`${link.id}:`)) this.linkTokens().delete(key);
        await this.alert({ title: 'A provider link was refused', body: `Your ${link.provider} link "${link.name}" now accepts subjects other than its own, so devicebasedauth.org stopped using it. Make the rule match exactly its subject, then create a new link.`, path: '#links', tag: `link-${link.id}` }, now);
        continue;
      }
      const due = outcome === 'refused' ? now + PROBE_INTERVAL_MS : now + HOUR;
      await this.saveLink(link.id, { probe_due_at: due, ...(outcome === 'refused' ? { probed_at: now } : {}) }, now, null);
      next = Math.min(next ?? Infinity, due);
    }
    return next;
  }
}
