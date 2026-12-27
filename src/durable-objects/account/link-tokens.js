import { assert } from '../../utils/errors.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import { charge } from '../ledger.js';
import { linkAdapter } from '../../providers/links/index.js';
import { VendorError } from '../../providers/links/http.js';
import { chooseLink, FAMILIES } from '../../services/broker.js';
import { withLinkEventPayment, linkEpoch } from './link-events.js';
import { linkKey, monthSpend } from './links.js';
import { monthOf } from '../../utils/time.js';

// A vendor token is handed out only while it has at least this long left.
const TOKEN_MARGIN_S = 60;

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

/**
 * Vendor tokens through the account's live provider links (links.js): for sites and devices
 * (link_token), the model broker (broker_fee), calls DBA makes itself (link_call) and DBA's own
 * features (delegated and app-only tokens). Each is minted, exchanged and kept in memory only.
 * Mixed into AccountDO (account-do.js): `this` is the account's object.
 */
export class AccountLinkTokens {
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
}
