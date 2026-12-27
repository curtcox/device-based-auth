import { assert } from '../../utils/errors.js';
import { randomId, derivedId } from '../../utils/ids.js';
import { rpc } from '../../utils/rpc.js';
import { price } from '../../utils/pricing.js';
import { signToken } from '../../auth/tokens.js';
import { sha256b64u } from '../../../packages/verify/src/jose.js';
import { charge } from '../ledger.js';
import { gateKey } from '../gates.js';
import { applyDueCircleChange } from '../circle-policy.js';
import { hasChosenMembers, isMemberKind, kindOf } from '../circle-people.js';
import { CIRCLE_LIMITS, circleConsentKey, mayApprove, visibleCircle } from '../circle-gates.js';

const accountId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const cleanLabel = value => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80) : '';

export class AccountCircles {
  async op_circles(_args, now) {
    return this.tx(async tx => {
      const items = [];
      for (const gate of (await tx.list({ prefix: 'gate:' })).values()) if (hasChosenMembers(gate)) {
        const current = await applyDueCircleChange(tx, gate, now);
        if (current.state !== 'deleted') items.push(visibleCircle(current));
      }
      return { items: items.sort((a, b) => a.created_at - b.created_at) };
    });
  }

  async op_circle({ id }, now) {
    return this.tx(async tx => {
      const gate = await applyDueCircleChange(tx, await tx.get(gateKey(id)), now);
      assert(hasChosenMembers(gate), 'not_found', 'Circle not found', 404);
      return visibleCircle(gate);
    });
  }

  /** Invitations are target-bound private links, shared manually; no unsolicited message. */
  async op_circle_invite({ id, member, label, as, operation }, now) {
    assert(as === undefined || isMemberKind(as), 'invalid_member', 'as must be "person" or "agent"');
    assert(accountId(member) && cleanLabel(label), 'invalid_member', 'A known DBA account id and a label are required');
    assert(typeof operation === 'string' && /^[\x21-\x7e]{1,128}$/.test(operation), 'idempotency_required', 'Send an Idempotency-Key of at most 128 visible ASCII characters');
    const owner = (await this.storage.get('profile')).account;
    assert(member !== owner, 'self_approval', 'Choose someone on another DBA account');
    const chargeId = await derivedId('circle-invite', id, operation);
    const intent = await sha256b64u(JSON.stringify({ member, label: cleanLabel(label), as }));
    const result = await this.tx(async tx => {
      const gate = await tx.get(gateKey(id)); assert(hasChosenMembers(gate), 'not_found', 'Circle not found', 404);
      assert(['pending', 'active'].includes(gate.state), 'circle_deleted', 'This circle was removed', 409);
      assert(as || gate.kind !== 'identity', 'invalid_member', 'Say whether a person or a software agent will confirm who you are (as)');
      const prior = await tx.get(`receipt:${chargeId}`);
      if (prior) {
        assert(prior.circle_intent === intent, 'idempotency_conflict', 'Invitation key reused with different settings', 409);
        return { invitation: prior.circle_invitation, cost: 0 };
      }
      gate.invitations = (gate.invitations || []).filter(i => i.expires_at > now);
      assert(!gate.members.some(m => m.account === member) && !gate.invitations.some(i => i.account === member), 'already_invited', 'This person is already a member or has an invitation', 409);
      assert(gate.members.length < CIRCLE_LIMITS.members && gate.invitations.length < CIRCLE_LIMITS.invitations, 'circle_limit', 'Circle member or invitation limit reached', 409);
      const invitation = { id: randomId('cinv', 16), account: member, label: cleanLabel(label), ...(as ? { as } : {}), expires_at: now + CIRCLE_LIMITS.invitationMs };
      const token = await this.circleInvitationToken(owner, id, invitation);
      await charge(tx, { id: chargeId, kind: 'trust_change', amount: price('trust_change'), receipt: { circle_intent: intent, circle_invitation: invitation } }, now);
      gate.invitations.push({ ...invitation, token_hash: await sha256b64u(token) });
      await tx.put(gateKey(id), gate);
      await this.audit(tx, now, 'circle.invited', { gate: id, member, invitation: invitation.id });
      return { invitation, cost: price('trust_change') };
    });
    const invitation = result.invitation;
    const token = await this.circleInvitationToken(owner, id, invitation);
    return { id: invitation.id, member: invitation.account, as: invitation.as ?? null, expires_at: invitation.expires_at, join_url: `${this.env.APP_ORIGIN}/app.html#circle-join/${encodeURIComponent(token)}`, cost_microdollars: result.cost };
  }

  circleInvitationToken(owner, gate, invitation) {
    return signToken('dbac_', { a: owner, g: gate, i: invitation.id, b: invitation.account, exp: Math.floor(invitation.expires_at / 1000) }, this.env.TOKEN_SIGNING_KEY);
  }

  async op_circle_invitation({ id, invitation, member, token }, now) {
    const gate = await this.storage.get(gateKey(id)); assert(hasChosenMembers(gate), 'not_found', 'Circle not found', 404);
    const joined = gate.members.find(m => m.account === member && m.invitation === invitation);
    if (joined) {
      assert(joined.invitation_hash === await sha256b64u(token), 'invalid_invitation', 'Invalid invitation', 403);
      return { circle: visibleCircle(gate, false), member_label: joined.label, account: (await this.storage.get('profile')).account, joined: true };
    }
    const found = gate.invitations.find(i => i.id === invitation && i.account === member && i.expires_at > now);
    assert(found && found.token_hash === await sha256b64u(token), 'invalid_invitation', 'Invitation expired, cancelled, or for another account', 403);
    return { circle: visibleCircle(gate, false), member_label: found.label, as: found.as ?? null, account: (await this.storage.get('profile')).account };
  }

  /** Called only after a signed-in recipient explicitly accepts their target-bound link. */
  async op_circle_join(args, now) {
    return this.tx(async tx => {
      const gate = await tx.get(gateKey(args.id)); assert(hasChosenMembers(gate), 'not_found', 'Circle not found', 404);
      assert(['pending', 'active'].includes(gate.state), 'circle_deleted', 'This circle was removed', 409);
      const joined = gate.members.find(m => m.account === args.member && m.invitation === args.invitation);
      if (joined) {
        assert(joined.invitation_hash === await sha256b64u(args.token), 'invalid_invitation', 'Invalid invitation', 403);
        return { circle: visibleCircle(gate, false), joined: true };
      }
      const found = gate.invitations.find(i => i.id === args.invitation && i.account === args.member && i.expires_at > now);
      assert(found && found.token_hash === await sha256b64u(args.token), 'invalid_invitation', 'Invitation expired, cancelled, or for another account', 403);
      assert(!gate.pending_change && !gate.pending_notice, 'circle_change_pending', 'Finish or cancel the current circle change before adding a member', 409);
      gate.policy_version = (gate.policy_version ?? 1) + 1;
      assert(gate.members.length < CIRCLE_LIMITS.members, 'circle_limit', 'Circle member limit reached', 409);
      // After activation a new approving coalition is a weakening, so new approval power waits.
      gate.members.push({ account: args.member, label: found.label, invitation: found.id, invitation_hash: found.token_hash, ...(found.as ? { stated: { owner: found.as, member: found.as } } : {}), joined_at: now, approve_after: gate.state === 'active' ? now + CIRCLE_LIMITS.weakeningMs : now, approval_announced: gate.state !== 'active', sharing: true });
      gate.invitations = gate.invitations.filter(i => i.id !== found.id);
      await tx.put(gateKey(gate.id), gate); await this.audit(tx, now, 'circle.joined', { gate: gate.id, member: args.member });
      return { circle: visibleCircle(gate, false), joined: true };
    });
  }

  /** Local consent prevents unsolicited gate invites even if someone guesses this account id. */
  async op_circle_consent({ owner, gate, label, as, kind }, now) {
    assert(accountId(owner) && typeof gate === 'string' && /^gate_[A-Za-z0-9]{8,64}$/.test(gate), 'invalid_invitation', 'Invalid circle');
    return this.tx(async tx => {
      const key = circleConsentKey(owner, gate);
      const known = await tx.get(key);
      if (known) { if (as && known.as !== as) await tx.put(key, { ...known, as }); }
      else {
        assert((await tx.list({ prefix: 'circle-consent:' })).size < 100, 'circle_limit', 'At most 100 circle memberships', 409);
        await tx.put(key, { owner, gate, label: cleanLabel(label), ...(as ? { as } : {}), ...(kind === 'identity' ? { kind } : {}), sharing: true, accepted_at: now });
      }
      return { ok: true };
    });
  }

  async op_circle_memberships() {
    return { items: [...(await this.storage.list({ prefix: 'circle-consent:' })).values()] };
  }

  async op_circle_cancel_invitation({ id, invitation }, now) {
    return this.tx(async tx => {
      const gate = await tx.get(gateKey(id)); assert(hasChosenMembers(gate), 'not_found', 'Circle not found', 404);
      const before = gate.invitations.length;
      gate.invitations = gate.invitations.filter(i => i.id !== invitation);
      if (gate.invitations.length !== before) {
        await tx.put(gateKey(id), gate); await this.audit(tx, now, 'circle.invitation_cancelled', { gate: id, invitation });
      }
      return { cancelled: true };
    });
  }

  async op_circle_consent_sharing({ owner, gate, enabled }, now) {
    assert(typeof enabled === 'boolean', 'invalid_sharing', 'enabled must be true or false');
    await this.tx(async tx => {
      const key = circleConsentKey(owner, gate); const row = await tx.get(key);
      assert(row, 'not_found', 'Circle membership not found', 404);
      await tx.put(key, { ...row, sharing: enabled });
      if (!enabled) for (const [k, r] of await tx.list({ prefix: 'ginv:' })) if (r.from_account === owner && r.gate === gate) await tx.delete(k);
      await this.audit(tx, now, enabled ? 'circle.receiving_on' : 'circle.receiving_off', { owner, gate });
    });
    const member = (await this.storage.get('profile')).account;
    let cleanupPending = false;
    try { await rpc(this.env.ACCOUNTS, owner, 'circle-recipient-sharing', { id: gate, member, enabled }); } catch { cleanupPending = true; }
    return { sharing: enabled, ...(cleanupPending ? { cleanup_pending: true } : {}) };
  }

  async op_circle_recipient_sharing({ id, member, enabled }) {
    return this.tx(async tx => {
      const gate = await tx.get(gateKey(id)); assert(hasChosenMembers(gate), 'not_found', 'Circle not found', 404);
      const found = gate.members.find(m => m.account === member); assert(found, 'not_a_member', 'Member not found', 404);
      found.receiving = enabled; await tx.put(gateKey(id), gate); return { ok: true };
    });
  }

  /**
   * One side (`by`: 'owner' or 'member') states what a member is. Saying "agent" only takes away and
   * counts at once, also for requests that wait. "person" counts once both sides have said it, and
   * never for one already called an agent: that needs a new invitation, with its day of waiting.
   */
  async op_circle_member_kind({ id, member, as, by }, now) {
    assert(isMemberKind(as), 'invalid_member', 'as must be "person" or "agent"');
    return this.tx(async tx => {
      const gate = await applyDueCircleChange(tx, await tx.get(gateKey(id)), now);
      assert(hasChosenMembers(gate), 'not_found', 'Circle not found', 404);
      const found = gate.members.find(m => m.account === member); assert(found, 'not_a_member', 'Circle member not found', 404);
      assert(as === 'agent' || kindOf(found) !== 'agent', 'circle_invitation_needed', 'An agent counts as a person only after it is removed and invited again as one', 409);
      found.stated = { ...found.stated, [by]: as };
      await tx.put(gateKey(id), gate);
      await this.audit(tx, now, 'circle.member_stated', { gate: id, member, as, by });
      return { as: kindOf(found), stated: found.stated };
    });
  }

  /** The member's own statement, kept beside their consent so that they see it. */
  async op_circle_membership_kind({ owner, gate, as }) {
    const member = (await this.storage.get('profile')).account;
    const key = circleConsentKey(owner, gate);
    assert(await this.storage.get(key), 'not_found', 'Circle membership not found', 404);
    const result = await rpc(this.env.ACCOUNTS, owner, 'circle-member-kind', { id: gate, member, as, by: 'member' });
    await this.tx(async tx => { const row = await tx.get(key); if (row) await tx.put(key, { ...row, as }); });
    return { as: result.as };
  }

  /** Re-check membership and delayed approval power on the authoritative asking account. */
  async op_circle_answerer({ id, member, decision }, now) {
    const gate = await this.tx(async tx => applyDueCircleChange(tx, await tx.get(gateKey(id)), now));
    const found = hasChosenMembers(gate) && gate.state === 'active' && gate.members.find(m => m.account === member && m.sharing && m.receiving !== false);
    assert(found, 'not_a_member', 'This circle no longer shares requests with this account', 403);
    assert((decision === 'deny' && gate.on_deny !== 'vote') || mayApprove(found, now), 'approval_not_active', 'This new approval role is still in its announced waiting period', 403);
    return { member: found.account, label: found.label };
  }

  async op_circle_sharing({ id, member, enabled }, now) {
    assert(typeof enabled === 'boolean', 'invalid_sharing', 'enabled must be true or false');
    const owner = (await this.storage.get('profile')).account;
    await this.tx(async tx => {
      const gate = await tx.get(gateKey(id)); assert(hasChosenMembers(gate), 'not_found', 'Circle not found', 404);
      const found = gate.members.find(m => m.account === member); assert(found, 'not_a_member', 'Circle member not found', 404);
      found.sharing = enabled; await tx.put(gateKey(id), gate);
      await this.audit(tx, now, enabled ? 'circle.sharing_on' : 'circle.sharing_off', { gate: id, member });
    });
    // Clear pending recipients' copies too. The source stops new disclosure before this I/O.
    let cleanupPending = false;
    try { await rpc(this.env.ACCOUNTS, member, 'circle-sharing-block', { owner, gate: id, enabled: !enabled }); } catch { cleanupPending = true; }
    return { sharing: enabled, ...(cleanupPending ? { cleanup_pending: true } : {}) };
  }

  async op_circle_sharing_block({ owner, gate, enabled = true }) {
    return this.tx(async tx => {
      const consent = await tx.get(circleConsentKey(owner, gate));
      if (consent) await tx.put(circleConsentKey(owner, gate), { ...consent, owner_blocked: enabled });
      if (enabled) for (const [key, row] of await tx.list({ prefix: 'ginv:' })) if (row.from_account === owner && row.gate === gate) await tx.delete(key);
      return { ok: true };
    });
  }
}
