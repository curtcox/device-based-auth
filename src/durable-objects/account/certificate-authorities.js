import { assert } from '../../utils/errors.js';
import { charge } from '../ledger.js';
import { price } from '../../utils/pricing.js';
import { RECORD_RETENTION_MS } from './shared.js';

export const CA_PER_ACCOUNT = 10;
const YEAR_MS = 365 * 86400000;
const key = id => `ca:${id}`;

/**
 * When a CA's record is deleted, its sealed key destroyed (todo/customer_ca_mtls.md §6, owner
 * decision §9 Q2): each create or upload prepays a year (RECORD_RETENTION_MS, as other records),
 * and a CA is kept until its certificate has been expired a year.
 */
const purgeAt = ca => Math.max(ca.paid_at + RECORD_RETENTION_MS, ca.not_after ? ca.not_after + YEAR_MS : 0);

/** pending (no certificate yet), active, or expired (its certificate's notAfter passed). */
export const caState = (ca, now) => !ca.chain ? 'pending' : ca.not_after <= now ? 'expired' : 'active';

/**
 * Customer certificate authorities (task B6 CA2): the account's CA records, each with its key
 * sealed by the Worker (src/api/certificate-authorities.js) before it reaches this object, so the
 * key is never stored or handled here in the clear. Mixed into AccountDO (account-do.js).
 */
export class AccountCertificateAuthorities {
  visibleCa(ca, now) {
    return {
      id: ca.id, label: ca.label, state: caState(ca, now), subject: ca.subject, audiences: ca.audiences, public_jwk: ca.public_jwk, csr: ca.csr,
      chain: ca.summary ?? [], not_after: ca.not_after ? Math.floor(ca.not_after / 1000) : null, issued: ca.issued,
      created_at: ca.created_at, updated_at: ca.updated_at, delete_after: Math.floor(purgeAt(ca) / 1000)
    };
  }

  async liveCa(tx, id) {
    const ca = await tx.get(key(id));
    assert(ca, 'unknown_ca', 'Certificate authority not found', 404);
    return ca;
  }

  async op_list_cas(_args, now) {
    const rows = await this.storage.list({ prefix: 'ca:' });
    return { items: [...rows.values()].map(ca => this.visibleCa(ca, now)) };
  }

  async op_get_ca({ id }, now) {
    return this.visibleCa(await this.liveCa(this.storage, id), now);
  }

  async op_create_ca({ id, input, public_jwk, sealed_key, csr }, now) {
    return this.tx(async tx => {
      const count = (await tx.list({ prefix: 'ca:' })).size;
      assert(count < CA_PER_ACCOUNT, 'too_many_cas', `An account can have up to ${CA_PER_ACCOUNT} certificate authorities; delete one first`, 409);
      const paid = await charge(tx, { kind: 'ca_create', amount: price('ca_create'), detail: { ca: id } }, now);
      const ca = { id, label: input.label, subject: input.subject, audiences: input.audiences, public_jwk, sealed_key, csr, issued: 0, created_at: now, updated_at: now, paid_at: now };
      await tx.put(key(id), ca);
      await this.scheduleWake(tx, purgeAt(ca));
      await this.audit(tx, now, 'ca.created', { id, label: ca.label });
      return { ...this.visibleCa(ca, now), cost_microdollars: paid.charged };
    });
  }

  /**
   * Store a chain the Worker checked against this CA's key (`public_x` names the key it checked,
   * so a CA deleted and remade meanwhile is not given another key's chain). Replaces any earlier
   * chain: renewal is the owner re-signing the same CSR.
   */
  async op_set_ca_chain({ id, public_x, chain, summary, not_after, issuer_name }, now) {
    return this.tx(async tx => {
      const ca = await this.liveCa(tx, id);
      assert(ca.public_jwk.x === public_x, 'unknown_ca', 'Certificate authority not found', 404);
      const paid = await charge(tx, { kind: 'ca_upload', amount: price('ca_upload'), detail: { ca: id } }, now);
      const renewed = !!ca.chain;
      Object.assign(ca, { chain, summary, not_after, issuer_name, updated_at: now, paid_at: now });
      await tx.put(key(id), ca);
      await this.scheduleWake(tx, purgeAt(ca));
      await this.audit(tx, now, renewed ? 'ca.certificate_replaced' : 'ca.certificate_uploaded', { id, not_after: Math.floor(not_after / 1000), sha256: summary[0]?.sha256 });
      return { ...this.visibleCa(ca, now), cost_microdollars: paid.charged };
    });
  }

  /** Delete: the sealed key goes with the record. Certificates already issued live at most 24 hours. */
  async op_delete_ca({ id }, now) {
    await this.tx(async tx => {
      await this.liveCa(tx, id);
      await tx.delete(key(id));
      await this.audit(tx, now, 'ca.deleted', { id });
    });
    return { id, deleted: true };
  }

  /** From the alarm: delete CAs past their kept time; returns when the next one falls due. */
  async purgeCas(now) {
    let next = null;
    for (const ca of (await this.storage.list({ prefix: 'ca:' })).values()) {
      const at = purgeAt(ca);
      if (at > now) { next = Math.min(next ?? Infinity, at); continue; }
      await this.tx(async tx => {
        await tx.delete(key(ca.id));
        await this.audit(tx, now, 'ca.expired_deleted', { id: ca.id });
      });
    }
    return next;
  }
}
