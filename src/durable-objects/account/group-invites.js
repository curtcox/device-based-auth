import { assert } from '../../utils/errors.js';
import { randomId } from '../../utils/ids.js';
import { rpc } from '../../utils/rpc.js';
import { noticeText } from '../../services/push.js';
import { price } from '../../utils/pricing.js';
import { charge, readBalance } from '../ledger.js';
import { gateKey } from '../gates.js';
import { circleConsentKey, mayApprove } from '../circle-gates.js';
import { hasChosenMembers } from '../circle-people.js';
import { confirmedNotice, identityCheckOf, refusalNotice } from '../identity-checks.js';
import { countsVotes } from '../circle-votes.js';
import { answerRequest, liveRequest, requestKey, visibleRequest } from '../gate-requests.js';
import { chargePayer } from './extra-gates.js';
import { HOUR } from '../../utils/time.js';

/**
 * Group gate invites (task B17 VX7, todo/group_gate.md §4.1–§4.2, G3). Both halves are mixed
 * into AccountDO (account-do.js):
 *
 * - **The asking account (A)**: after a request naming a group gate opens, find the gate's
 *   eligible approvers (the roster's live members of the group, mapped through the registry to
 *   the DBA accounts that linked them, minus A when `exclude_owner`) and invite up to
 *   GROUP_INVITE_LIMITS.fanout of them, a random sample when there are more. The gate's delivery
 *   becomes "failed" when nobody could be invited, so its entry waits for its timeout.
 * - **An invited account (B)**: accept or drop the invite (invites off, the asker muted, per-
 *   approver rate limits), store it until its deadline and tell B's browsers.
 *
 * - **Answers (G4)**: B's answer reaches A through the Worker (src/api/group-invites.js), which
 *   re-checks the identity first; A counts it (gate-requests.js answerAsMember) and, once the
 *   request settles, tells every invitee to drop its invite.
 *
 * A never learns who was invited, only who answered; B never learns who else was.
 */
export const GROUP_INVITE_LIMITS = Object.freeze({ fanout: 25, perHour: 30, perHourFromOne: 10, live: 200, mutes: 100 });
const SETTINGS = 'group-invites:settings';
const RATE = 'group-invites:rate';
const inviteKey = id => `ginv:${id}`;
const muteKey = account => `gmute:${account}`;

/** Group gates of a request still to be fanned out. */
export const groupTargets = req => req.entries.flatMap((e, i) => e.gates.filter(g => (g.kind === 'group' || hasChosenMembers(g)) && g.state === 'sent' && !g.invites).map(g => ({ entry: i, gate: g.id })));

export class AccountGroupInvites {
  // ---- The asking account ------------------------------------------------------

  /** Invite the eligible members of each group gate of a new request (after the response). */
  async sendGroupInvites(id, account) {
    const req = await this.storage.get(requestKey(id));
    if (!req || req.unpaid) return;
    const results = [];
    for (const { entry, gate: gateId } of groupTargets(req)) {
      const gate = await this.storage.get(gateKey(gateId));
      if (!gate) continue;
      const now = Date.now();
      // Someone who has left the organisation cannot keep asking its people (decision 4).
      const asker = await this.groupAsker(gate, now);
      if (!asker) { results.push({ entry, gate: gateId, invitees: [], reason: 'not_a_member' }); continue; }
      const eligible = sample(await this.groupEligible(gate, account, now), GROUP_INVITE_LIMITS.fanout);
      // Each invite is paid for before it is sent (group_invite); a balance short of all of them
      // sends as many as it pays for, and none leaves the entry to its timeout (todo/group_gate.md §7).
      const paid = eligible.length ? await this.chargeInvites(eligible.length, gate.id, req, account) : 0;
      if (eligible.length && !paid) { results.push({ entry, gate: gateId, invitees: [], reason: 'unpaid' }); continue; }
      const chosen = eligible.slice(0, paid);
      const invite = await inviteFor(req, { entry, gate, asker, account, asked: chosen.length });
      const sent = await Promise.all(chosen.map(c => rpc(this.env.ACCOUNTS, c.account, 'group-invite', { ...invite, identity: c.identity }).then(r => r.invite ? { account: c.account, identity: c.identity, invite: r.invite } : null, () => null)));
      const invitees = sent.filter(Boolean);
      results.push({ entry, gate: gateId, invitees, dropped: chosen.length - invitees.length, reason: chosen.length ? (invitees.length ? null : 'nobody_reachable') : 'no_eligible_members' });
    }
    if (!results.length) return;
    await this.tx(async tx => {
      const fresh = await tx.get(requestKey(id));
      if (!fresh) return;
      for (const r of results) {
        const g = fresh.entries[r.entry].gates.find(x => x.id === r.gate);
        if (!g || g.state !== 'sent') continue;
        // Kept for G4 (counting answers, settle notices); never shown to A (visibleRequest).
        g.invites = { invitees: r.invitees, dropped: r.dropped ?? 0 };
        // The owner may have voted before anyone was asked.
        g.approvals ??= [];
        if (countsVotes(g)) g.refusals ??= [];
        if (!r.invitees.length) { g.state = 'failed'; g.reason = r.reason; }
      }
      await tx.put(requestKey(id), fresh);
    });
  }

  /** Charge for up to `count` invites; returns how many were paid for. */
  async chargeInvites(count, gate, { id: request, payer }, account) {
    const each = price('group_invite');
    if (payer) {
      // The site that asked for more proof pays for all of them, or nobody is asked.
      const item = { kind: 'group_invite', amount: count * each, aggregate: true, detail: { gate, request, invites: count } };
      return chargePayer(this, payer, account, item, Date.now()).then(() => count, error => { if (error.status === 402) return 0; throw error; });
    }
    return this.tx(async tx => {
      const now = Date.now();
      const affordable = Math.min(count, Math.floor((await readBalance(tx, now)).balance_microdollars / each));
      if (affordable <= 0) return 0;
      try { await charge(tx, { kind: 'group_invite', amount: affordable * each, aggregate: true, detail: { gate, request, invites: affordable } }, now); }
      catch (error) { if (this.softRefusal(error)) return 0; throw error; }
      return affordable;
    });
  }

  /**
   * How A appears to invitees: A's own linked identity at the gate's vendor that is a live member
   * of its organisation ({ provider, subject, display }), or null when A has none any more.
   */
  async groupAsker(gate, now) {
    if (hasChosenMembers(gate)) return { provider: 'dba', subject: (await this.storage.get('profile')).account, display: { name: gate.label } };
    const records = [...(await this.storage.list({ prefix: 'mbr:' })).values()].filter(r => r.provider === gate.provider && r.org === gate.org && r.group === undefined && r.member && r.expires_at > now);
    for (const identity of (await this.storage.list({ prefix: 'idn:' })).values()) {
      if (records.some(r => r.identity === identity.id)) return { provider: identity.provider, subject: identity.subject, display: identity.display ?? {} };
    }
    return null;
  }

  /** The accounts that may approve for a group gate: [{ account, identity }], one per account. */
  async groupEligible(gate, account, now) {
    // Where refusals are votes, a member without a vote yet is not asked (nor paid for).
    if (hasChosenMembers(gate)) return gate.members.filter(m => m.account !== account && (gate.on_deny === 'vote' ? mayApprove(m, now) : m.sharing && m.receiving !== false)).map(m => ({ account: m.account, identity: `dba:${m.account}` }));
    const { members } = await rpc(this.env.ROSTERS, `${gate.provider}|${gate.org}`, 'roster-members', { group: gate.group ?? '' });
    if (!members.length) return [];
    const { accounts } = await rpc(this.env.REGISTRY, 'global', 'identity-accounts', { keys: members.map(m => m.identity) });
    const seen = new Map();
    for (const m of members) {
      const owner = accounts[m.identity];
      if (!owner || seen.has(owner) || (gate.exclude_owner && owner === account)) continue;
      seen.set(owner, { account: owner, identity: m.identity });
    }
    return [...seen.values()];
  }

  /**
   * A member's answer, relayed by the Worker from their account (POST /api/v1/group-invites/:id/
   * answer) once it checked the identity is still theirs and still a member. Returns the status
   * and, once settled, tells the other invitees (best effort; invites also end at the deadline).
   */
  async op_group_answer({ request: id, entry, gate, decision, proof, answerer, account }, now) {
    const byTimeout = [];
    const req = await this.tx(async tx => {
      byTimeout.length = 0;
      const found = await liveRequest(tx, id, now);
      await answerRequest(tx, found, { entry, gate, decision, proof, answerer: { ...answerer, owner: answerer.account === account, asker: account } }, now);
      await this.audit(tx, now, decision === 'allow' ? 'gate.approved' : 'gate.refused', { id, gate, cid: found.cid, action: found.action, audience: found.audience, by: 'member', member: { provider: answerer.provider, subject: answerer.subject }, ...(proof?.reason ? { reason: proof.reason } : {}), ...(proof?.check ? { method: proof.check.method, receipt_sha256: proof.check.receipt_sha256 } : {}) });
      await this.auditUnanswered(tx, found, now, byTimeout);
      return found;
    });
    this.announceTimeouts(byTimeout, now);
    if (proof?.reason) await this.alert(refusalNotice(req, proof.reason), now);
    // A yes is told too: whoever holds the owner's phone may also be the one who confirms.
    else if (proof?.check) await this.alert(confirmedNotice(req, proof.check.method, await this.memberLabel(gate, answerer)), now);
    if (req.outcome) this.background(this.settleGroupInvites(req, account));
    const visible = visibleRequest(req, now);
    return { status: visible.status, entry: visible.entries[entry ?? 0] ? { outcome: visible.entries[entry ?? 0].outcome } : null };
  }

  /** What the owner calls a member of one of their gates. */
  async memberLabel(gate, { subject }) {
    return (await this.storage.get(gateKey(gate)))?.members?.find(m => m.account === subject)?.label ?? subject;
  }

  /** Tell every invitee of a settled request to drop its invite. */
  async settleGroupInvites(req, account) {
    const invitees = req.entries.flatMap(e => e.gates.flatMap(g => g.invites?.invitees ?? []));
    await Promise.all(invitees.map(i => rpc(this.env.ACCOUNTS, i.account, 'group-invite-settled', { from_account: account, request: req.id, outcome: req.outcome }).catch(() => null)));
  }

  // ---- An invited account ------------------------------------------------------

  /** What the Worker needs to relay an answer to an invite: the invite and the identity it names. */
  async op_group_invite_for_answer({ id }, now) {
    const invite = await this.storage.get(inviteKey(id));
    assert(invite && invite.deadline > now, 'not_found', 'Invite not found or expired', 404);
    if (invite.provider === 'dba') {
      const consent = await this.storage.get(circleConsentKey(invite.from_account, invite.gate));
      const account = (await this.storage.get('profile')).account;
      assert(consent?.sharing && !consent.owner_blocked && invite.identity === `dba:${account}`, 'not_a_member', 'Circle sharing is off or was not accepted', 403);
      return { invite, identity: { key: `dba:${account}`, provider: 'dba', subject: account, display: {} } };
    }
    const identity = [...(await this.storage.list({ prefix: 'idn:' })).values()].find(i => i.key === invite.identity);
    assert(identity, 'identity_not_linked', 'The identity this invite was for is no longer linked to your account', 403);
    return { invite, identity: { key: identity.key, provider: identity.provider, subject: identity.subject, display: identity.display ?? {} } };
  }

  /** Record this account's answer on its invite (it stays listed, marked, until settled). */
  async op_group_invite_answered({ id, decision }, now) {
    return this.tx(async tx => {
      const invite = await tx.get(inviteKey(id));
      if (!invite) return { ok: false };
      await tx.put(inviteKey(id), { ...invite, answered: { decision, at: now } });
      await this.audit(tx, now, decision === 'allow' ? 'group_invite.approved' : 'group_invite.refused', { invite: id, asker: invite.asker, action: invite.action, audience: invite.audience });
      return { ok: true };
    });
  }

  /** The asking account says a request settled: its invites here go. */
  async op_group_invite_settled({ from_account, request }) {
    return this.tx(async tx => {
      let removed = 0;
      for (const [key, row] of await tx.list({ prefix: 'ginv:' })) if (row.from_account === from_account && row.request === request) { await tx.delete(key); removed++; }
      return { removed };
    });
  }

  /** Accept (store and announce) or drop an invite from another account. */
  async op_group_invite(invite, now) {
    const result = await this.tx(async tx => {
      if ((await tx.get(SETTINGS))?.enabled === false) return { dropped: 'off' };
      if (await tx.get(muteKey(invite.from_account))) return { dropped: 'muted' };
      // The roster said this account linked the identity; it may have been unlinked since.
      if (invite.provider === 'dba') {
        const consent = await tx.get(circleConsentKey(invite.from_account, invite.gate));
        const account = (await tx.get('profile')).account;
        if (!consent?.sharing || consent.owner_blocked || invite.identity !== `dba:${account}`) return { dropped: 'not_consented' };
      } else if (![...(await tx.list({ prefix: 'idn:' })).values()].some(i => i.key === invite.identity)) return { dropped: 'unlinked' };
      if (invite.deadline <= now) return { dropped: 'expired' };
      const rate = ((await tx.get(RATE)) ?? []).filter(r => r.at > now - HOUR);
      if (rate.length >= GROUP_INVITE_LIMITS.perHour || rate.filter(r => r.from === invite.from_account).length >= GROUP_INVITE_LIMITS.perHourFromOne) return { dropped: 'throttled' };
      const live = await this.pruneInvites(tx, now);
      if (live.length >= GROUP_INVITE_LIMITS.live) return { dropped: 'throttled' };
      const row = { id: randomId('ginv', 16), ...cleanInvite(invite), created_at: now };
      await tx.put(inviteKey(row.id), row);
      await tx.put(RATE, [...rate, { at: now, from: invite.from_account }]);
      return { invite: row.id, row };
    });
    if (result.row) {
      const r = result.row;
      const who = `${providerName(r.asker.provider)} ${noticeText(r.asker.display?.login ?? r.asker.display?.upn ?? r.asker.display?.email ?? r.asker.subject, 80)}`;
      if (r.identity_check) this.notify({ title: `Is it really them? “${noticeText(r.label, 80)}”`, body: `Someone using the account ${noticeText(r.identity_check.question.person, 80)} wants to ${noticeText(r.action, 120)} at ${noticeText(r.audience)}. Meet them, or call them on a number you already have, before you answer.`, path: '#approvals', tag: `ginv-${r.id}` }, now);
      else this.notify({ title: `Approval asked of “${noticeText(r.label, 80)}”`, body: `${who} asks ${r.n > 1 ? `${r.n} members` : 'a member'} of “${noticeText(r.label, 80)}” to approve ${noticeText(r.action, 120)}${r.resource ? ` on ${noticeText(r.resource, 120)}` : ''} at ${noticeText(r.audience)}.`, path: '#approvals', tag: `ginv-${r.id}` }, now);
    }
    return result.invite ? { invite: result.invite } : { dropped: result.dropped };
  }

  /** Delete invites past their deadline; returns the live ones. */
  async pruneInvites(tx, now) {
    const live = [];
    for (const [key, row] of await tx.list({ prefix: 'ginv:' })) {
      if (row.deadline <= now) await tx.delete(key); else live.push(row);
    }
    return live;
  }

  /** GET /api/v1/group-invites: the live invites, whether invites are on, and the muted askers. */
  async op_list_group_invites(_args, now) {
    const items = [...(await this.storage.list({ prefix: 'ginv:' })).values()].filter(r => r.deadline > now).sort((a, b) => b.created_at - a.created_at).map(visibleInvite);
    const muted = [...(await this.storage.list({ prefix: 'gmute:' })).values()].map(m => ({ id: m.id, asker: m.asker, muted_at: m.muted_at }));
    return { items, enabled: (await this.storage.get(SETTINGS))?.enabled !== false, muted };
  }

  /** Mute the account that sent an invite: its invites are dropped from now on, and these go. */
  async op_mute_group_invites({ id }, now) {
    return this.tx(async tx => {
      const invite = await tx.get(inviteKey(id));
      assert(invite, 'not_found', 'Invite not found', 404);
      const existing = await tx.get(muteKey(invite.from_account));
      if (!existing) assert((await tx.list({ prefix: 'gmute:' })).size < GROUP_INVITE_LIMITS.mutes, 'too_many_mutes', `At most ${GROUP_INVITE_LIMITS.mutes} askers can be muted`, 409);
      const mute = existing ?? { id: randomId('gmu', 12), asker: invite.asker, muted_at: now };
      await tx.put(muteKey(invite.from_account), mute);
      for (const [key, row] of await tx.list({ prefix: 'ginv:' })) if (row.from_account === invite.from_account) await tx.delete(key);
      await this.audit(tx, now, 'group_invites.muted', { mute: mute.id, asker: invite.asker });
      return { id: mute.id, asker: mute.asker, muted_at: mute.muted_at };
    });
  }

  async op_unmute_group_invites({ id }, now) {
    return this.tx(async tx => {
      const found = [...await tx.list({ prefix: 'gmute:' })].find(([, m]) => m.id === id);
      assert(found, 'not_found', 'Mute not found', 404);
      await tx.delete(found[0]);
      await this.audit(tx, now, 'group_invites.unmuted', { mute: id });
      return { id, unmuted: true };
    });
  }

  /** Turn group invites on or off; off drops new invites (and clears the waiting ones). */
  async op_set_group_invites({ enabled }, now) {
    return this.tx(async tx => {
      await tx.put(SETTINGS, { enabled });
      if (!enabled) for (const key of (await tx.list({ prefix: 'ginv:' })).keys()) await tx.delete(key);
      await this.audit(tx, now, enabled ? 'group_invites.on' : 'group_invites.off', {});
      return { enabled };
    });
  }
}

/** What each of the `asked` members of a gate is told about a request of `account`. */
async function inviteFor(req, { entry, gate, asker, account, asked }) {
  const e = req.entries[entry];
  const ownerVotes = e.gates.some(g => g.id === gate.id && g.owner_votes);
  const chosen = hasChosenMembers(gate);
  return {
    from_account: account, request: req.id, entry, gate: gate.id, asker, label: gate.label, provider: chosen ? 'dba' : gate.provider, org: chosen ? account : gate.org, ...(gate.group ? { group: gate.group } : {}),
    n: gate.n, of: asked + (ownerVotes ? 1 : 0), on_deny: gate.on_deny ?? 'veto', ...(ownerVotes ? { owner_votes: true } : {}), ...(gate.min_people ? { min_people: gate.min_people } : {}),
    purpose: req.purpose, action: req.action, resource: req.resource, audience: req.audience, device_name: req.device_name, deadline: e.deadline, ...(e.not_before ? { not_before: e.not_before } : {}),
    ...(gate.kind === 'identity' ? { identity_check: await identityCheckOf(req, entry, gate.id, account) } : {})
  };
}

/** The invite as B stores it (what A sent, bounded): never A's account id beyond from_account. */
function cleanInvite(i) {
  return {
    from_account: i.from_account, request: i.request, entry: i.entry, gate: i.gate, identity: i.identity, asker: i.asker,
    label: i.label, provider: i.provider, org: i.org, ...(i.group ? { group: i.group } : {}), n: i.n, of: i.of, on_deny: i.on_deny, ...(i.owner_votes ? { owner_votes: true } : {}), ...(i.min_people ? { min_people: i.min_people } : {}), purpose: i.purpose,
    action: i.action, resource: i.resource ?? null, audience: i.audience, device_name: i.device_name ?? null, deadline: i.deadline, ...(i.not_before ? { not_before: i.not_before } : {}),
    ...(i.identity_check ? { identity_check: i.identity_check } : {})
  };
}

/** What B sees: who asks (their vendor identity), for what, until when. Not A's account id. */
const visibleInvite = r => ({
  id: r.id, ...(r.identity_check ? { kind: 'identity', identity_check: r.identity_check } : {}), asker: r.asker, label: r.label, provider: r.provider, org: r.org, ...(r.group ? { group: r.group } : {}), n: r.n, ...(r.of ? { of: r.of } : {}), on_deny: r.on_deny ?? 'veto', ...(r.owner_votes ? { owner_votes: true } : {}), ...(r.min_people ? { min_people: r.min_people } : {}),
  purpose: r.purpose, action: r.action, resource: r.resource, audience: r.audience, device_name: r.device_name, created_at: r.created_at, deadline: r.deadline,
  ...(r.not_before ? { not_before: r.not_before } : {}),
  ...(r.answered ? { answered: r.answered } : {})
});

const providerName = p => ({ github: 'GitHub', microsoft: 'Microsoft', google: 'Google' })[p] ?? p;

/** Up to `n` items, a uniformly random sample when there are more. */
function sample(items, n) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n);
}
