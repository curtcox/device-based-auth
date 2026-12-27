import { assert } from '../../utils/errors.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import { randomId } from '../../utils/ids.js';
import { charge } from '../ledger.js';
import { price as operationPrice } from '../../utils/pricing.js';
import { scheduleCompaction } from './shared.js';
import { linkAdapter, linkOffered } from '../../providers/links/index.js';
import { VendorError } from '../../providers/links/http.js';
import { sealProviderSecret, unsealProviderSecret } from '../../services/sealing.js';
import { withLinkEventPayment, linkEpoch } from './link-events.js';
import { mintWorkloadJwt, workloadIssuer, linkSubject, probeSubject, MAX_SUBJECT_BYTES } from '../../services/workload-issuer.js';
import { DAY, HOUR, HOUR_SECONDS, monthOf } from '../../utils/time.js';

const MAX_LINKS = 50;
const PROBE_INTERVAL_MS = 7 * DAY;
/** The storage key of a link's record. */
export const linkKey = id => `lnk:${id}`;
// The AAD of a secret link's sealed secret: bound to the link, so it cannot be moved to another.
const linkSealScope = link => ({ provider: link.provider, instance: 'link', installationId: link.subject, kind: `lnk:${link.id}` });

/**
 * Provider links (task B17 VX2, todo/vendor_integrations.md §4): the account's links to its own
 * Google project, Azure tenant, Anthropic or OpenAI organization, each trusting DBA's workload
 * issuer for one exact subject. One state machine for every vendor:
 * verifying → live (exchange, a harmless call, and a negative probe passed) → needs_attention
 * (a later exchange or probe failed) or refused (a probe subject was accepted: the rule is too
 * broad). Handing out vendor tokens through a live link is link-tokens.js.
 * Mixed into AccountDO (account-do.js): `this` is the account's object.
 */

/**
 * What a link cost this month in DBA's own fees (link_token and broker_fee, VX10 spend rows); the
 * vendor bills its own usage to the link owner's organization, which DBA does not see.
 */
export function monthSpend(row, now) {
  const month = monthOf(now);
  if (row?.month !== month) return { month, microdollars: 0, calls: 0, link_token: 0, broker_fee: 0, link_call: 0 };
  return { month, microdollars: row.microdollars, calls: row.calls, link_token: row.link_token ?? 0, broker_fee: row.broker_fee ?? 0, link_call: row.link_call ?? 0 };
}

function atLimit(link, spend) {
  return link.status === 'live' && link.monthly_cap_microdollars != null && spend.microdollars + Math.min(operationPrice('link_token'), operationPrice('broker_fee')) > link.monthly_cap_microdollars;
}

/** May the first Verify still bring target members? What a link acts as is fixed once it has worked. */
const takesTarget = link => !link.verified_at && link.status !== 'refused';

export class AccountLinks {
  /** Vendor access tokens by link and scope: only in this object's memory, never in storage. */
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
