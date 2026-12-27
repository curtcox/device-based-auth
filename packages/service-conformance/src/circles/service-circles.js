// Service-to-circle attachments (spec/service-circles.md): an owner's circle of two other people
// protects a hashbin.org account. The suite plays hashbin.org's registered operator (the adapter's
// audienceOperator hook) and checks consent, the binding, enforcement with the circle's quorum and
// minimum wait, one-use approvals, status reads, and an announced release that is cancelled.
// The release itself takes a day and is not waited for.
import { createProof } from '../../../verify/src/index.js';
import { check, describe } from '../context.js';
import { newDevice, enrollAndApprove } from '../device.js';

const AUDIENCE = 'hashbin.org';
const MIN_WAIT_S = 15;
const resourceOf = ({ binding, gate, service_account: account }) => `service-circle:${binding}:${gate}:${account}`;

/** Make a circle of `members` for `owner`, invited and accepted, and activate it. */
async function makeCircle(ctx, owner, members) {
  const made = await ctx.call('POST', '/api/v1/gates', { auth: owner.authorization, body: { kind: 'circle', label: 'Conformance circle', n: 2, min_wait_s: MIN_WAIT_S } });
  check(made.status === 200 && typeof made.body.id === 'string', `POST /api/v1/gates (circle): ${describe(made)}`);
  const gate = made.body.id;
  for (const member of members) {
    const invited = await ctx.call('POST', `/api/v1/circles/${gate}/invitations`, { auth: owner.authorization, headers: { 'Idempotency-Key': `invite-${member.name}` }, body: { account: member.name, label: member.name } });
    check(invited.status === 200 && typeof invited.body.join_url === 'string', `POST /api/v1/circles/{id}/invitations: ${describe(invited)}`);
    const token = decodeURIComponent(new URL(invited.body.join_url).hash.slice('#circle-join/'.length));
    const accepted = await ctx.call('POST', '/api/v1/circle-invitations/accept', { auth: member.authorization, body: { token } });
    check(accepted.status === 200, `POST /api/v1/circle-invitations/accept: ${describe(accepted)}`);
  }
  const activated = await ctx.call('POST', `/api/v1/gates/${gate}/activate`, { auth: owner.authorization, body: {} });
  check(activated.status === 200, `POST /api/v1/gates/{id}/activate: ${describe(activated)}`);
  return gate;
}

/** Everything a service-circle case needs; null (skipped) without an audience operator. */
async function setup(ctx, label) {
  const operatorSession = await ctx.adapter.audienceOperator?.(ctx, AUDIENCE);
  if (!operatorSession) return null;
  const [owner, first, second] = [await ctx.owner(`${label}o`), await ctx.owner(`${label}a`), await ctx.owner(`${label}b`)];
  for (const who of [owner, first, second]) await ctx.fund(who, 2_000_000);
  await ctx.fund(operatorSession, 1_000_000);
  const gate = await makeCircle(ctx, owner, [first, second]);
  const key = await ctx.call('POST', '/api/v1/keys', { auth: operatorSession.authorization, body: { name: 'Conformance HashBin verifier', scopes: ['authorize'] } });
  check(key.status === 200, `POST /api/v1/keys as ${AUDIENCE}'s operator: ${describe(key)}`);
  const binding = { binding: crypto.randomUUID(), gate, service_account: `sc_${ctx.run}_${label}`, mode: 'bind' };
  const resource = resourceOf(binding);
  const operator = (path, body) => ctx.call('POST', path, { auth: `ApiKey ${key.body.secret}`, body });
  /** A device of the owner's, for hashbin.org, with `grants`. */
  const identity = async grants => { const device = await newDevice(); await enrollAndApprove(ctx, owner, device, { aud: [AUDIENCE], grants }); return device; };
  const initial = await identity([{ actions: ['hashbin:circle:manage'], resources: [resource] }, { actions: ['hashbin:content:write'] }]);
  /** The operator's online call for `device`: bind or authorize with a service_circle. */
  const ask = async ({ device = initial, service_circle = binding, action = 'hashbin:circle:manage', resource: target = resource } = {}) => {
    const url = 'https://hashbin.org/api/content';
    const proof = await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential: device.credential });
    return operator(service_circle.mode === 'bind' ? '/api/v1/service-circles/bind' : '/api/v1/authorize', { credential: device.credential, proof, request: { method: 'POST', url }, audience: AUDIENCE, action, resource: target, service_circle });
  };
  const status = (extra = {}) => operator('/api/v1/service-circles/status', { audience: AUDIENCE, account: null, binding: binding.binding, ...extra });
  return { owner, members: [first, second], gate, binding, resource, operator, identity, initial, ask, status };
}

const skipped = 'the adapter has no audienceOperator for hashbin.org (spec/service-conformance.md §3)';

/** What an allowed decision says of the circle (spec/credential.md §8). */
function checkEvidence(gates, gate) {
  const passed = (gates || []).find(g => g.gate === gate); const rule = passed?.rule;
  check(passed?.kind === 'circle' && rule?.approvals === 2 && rule.of === 2 && rule.on_deny === 'veto' && rule.owner_votes === false && rule.min_wait_s === MIN_WAIT_S, `the allow must give the circle's rule: ${JSON.stringify(gates)}`);
  check(passed.approvers?.length === 2 && passed.approvers.every(a => a.provider === 'dba' && typeof a.subject === 'string' && ['person', 'agent', 'unstated'].includes(a.as)), `each approver needs provider, subject and as: ${JSON.stringify(passed.approvers)}`);
}

export const cases = [
  {
    id: 'circles.service.bind', spec: 'spec/service-circles.md (Initial consent)',
    title: 'Binding quotes without effect, needs the exact consent, returns the binding and aggregate policy without a roster, and cannot be replaced',
    async run(ctx) {
      const s = await setup(ctx, 'cbind');
      if (!s) return { skipped };
      const quote = await s.operator('/api/v1/service-circles/bind?dry_run=1', {});
      check(quote.status === 200 && quote.body.dry_run === true && quote.body.operation === 'trust_change', `bind?dry_run=1 must quote trust_change: ${describe(quote)}`);
      const account = (await ctx.call('GET', '/api/v1/whoami', { auth: s.owner.authorization })).body.account;
      check((await s.status({ account })).status === 404, 'a dry run must create no binding');
      const wrong = await s.ask({ resource: s.gate });
      check(wrong.body?.allow !== true, `binding with another resource must be refused: ${describe(wrong)}`);
      check((await s.status({ account })).status === 404, 'a refused binding must create nothing');
      const bound = await s.ask();
      check(bound.status === 200 && bound.body.allow === true && bound.body.expires_in === 0 && bound.body.account === account, `POST /api/v1/service-circles/bind: ${describe(bound)}`);
      const made = bound.body.circle_binding;
      check(made && made.id === s.binding.binding && made.gate === s.gate && made.service_account === s.binding.service_account && made.state === 'active', `circle_binding must name the binding, gate and service account, active: ${JSON.stringify(made)}`);
      check(bound.body.circle_policy?.gate?.n === 2 && bound.body.circle_policy.gate.min_wait_s === MIN_WAIT_S, `circle_policy must give the aggregate policy: ${JSON.stringify(bound.body.circle_policy)}`);
      const text = JSON.stringify(bound.body);
      for (const member of s.members) check(!text.includes(member.name), 'the binding reply must not contain the private roster');
      const replacement = { ...s.binding, binding: crypto.randomUUID() };
      const again = await s.ask({ service_circle: replacement, resource: resourceOf(replacement) });
      check(again.body?.allow !== true && again.body.code === 'circle_binding_exists', `another binding for the same service account must be refused with circle_binding_exists: ${describe(again)}`);
      const listed = await ctx.call('GET', `/api/v1/circles/${s.gate}/services`, { auth: s.owner.authorization });
      check(listed.status === 200 && JSON.stringify(listed.body.bindings) === JSON.stringify([made]), `the owner's list must show the binding: ${describe(listed)}`);
    }
  },
  {
    id: 'circles.service.status', spec: 'spec/service-circles.md (Announced release, App review metadata)',
    title: 'Only the operator reads a binding\'s status, uncached; an announced release shows and a cancellation clears it',
    async run(ctx) {
      const s = await setup(ctx, 'cstat');
      if (!s) return { skipped };
      check((await s.ask()).body.allow === true, 'binding');
      const account = (await ctx.call('GET', '/api/v1/whoami', { auth: s.owner.authorization })).body.account;
      const status = await s.status({ account });
      check(status.status === 200 && status.body.binding?.id === s.binding.binding && status.body.binding.state === 'active' && status.body.release === null, `POST /api/v1/service-circles/status: ${describe(status)}`);
      check((status.headers.get('Cache-Control') || '').includes('no-store'), 'the status reply must be no-store');
      check((await s.status({ account, extra: true })).status === 400, 'a status call with other members must be refused');
      const stranger = await ctx.owner('cstatx');
      check((await ctx.call('POST', '/api/v1/service-circles/status', { auth: stranger.authorization, body: { audience: AUDIENCE, account, binding: s.binding.binding } })).status === 403, 'someone other than the operator must be refused');
      const quote = await ctx.call('GET', `/api/v1/circles/${s.gate}/change-quote`, { auth: s.owner.authorization });
      check(quote.status === 200, `GET /api/v1/circles/{id}/change-quote: ${describe(quote)}`);
      const proposed = await ctx.call('POST', `/api/v1/circles/${s.gate}/changes`, { auth: s.owner.authorization, headers: { 'Idempotency-Key': `detach-${ctx.run}` }, body: { version: quote.body.version, max_cost_microdollars: quote.body.price_microdollars, detach_service: s.binding.binding } });
      check(proposed.status === 200 && typeof proposed.body.id === 'string', `proposing the release: ${describe(proposed)}`);
      let release = null;
      for (let i = 0; i < 20 && !release; i++) { release = (await s.status({ account })).body.release; if (!release) await ctx.pause(1000); }
      check(release && release.kind === 'detach-service' && ['announcing', 'waiting'].includes(release.status) && typeof release.requested_at === 'number', `an announced release must show in status: ${JSON.stringify(release)}`);
      check(release.effective_at === null || release.effective_at - release.requested_at >= 24 * 3600 * (release.effective_at > 1e12 ? 1000 : 1), 'a release must wait a full day');
      check((await s.status({ account })).body.binding.state === 'active', 'a release being announced must not release protection');
      const cancelled = await ctx.call('DELETE', `/api/v1/circles/${s.gate}/changes/${proposed.body.id}`, { auth: s.owner.authorization });
      check(cancelled.status === 200, `cancelling the release: ${describe(cancelled)}`);
      const after = await s.status({ account });
      check(after.body.release === null && after.body.binding.state === 'active', `a cancelled release must clear and keep the binding: ${describe(after)}`);
    }
  },
  {
    id: 'circles.service.enforce', spec: 'spec/service-circles.md (Each protected action)',
    title: 'Once bound, every protected action waits for the circle\'s quorum and minimum wait, even for an ungated credential, and an approval is used once',
    async run(ctx) {
      const s = await setup(ctx, 'cenf');
      if (!s) return { skipped };
      check((await s.ask()).body.allow === true, 'binding');
      const enforce = { ...s.binding, mode: 'enforce' };
      const plain = await s.identity([{ actions: ['hashbin:content:write'] }]);
      const ask = device => s.ask({ device, service_circle: enforce, action: 'hashbin:content:write', resource: 'conformance-file' });
      const pending = await ask(plain);
      check(pending.body.allow === false && pending.body.code === 'gate_pending', `an ungated credential must still wait for the circle: ${describe(pending)}`);
      const id = pending.body.gate_request.id;
      const owners = await ctx.call('POST', `/api/v1/gate-requests/${id}/answer`, { auth: s.owner.authorization, body: { gate: s.gate, decision: 'allow' } });
      check(owners.status === 403, `the account owner must not answer for the circle, got ${describe(owners)}`);
      const started = Date.now();
      for (const member of s.members) {
        let items = [];
        for (let i = 0; i < 20 && !items.length; i++) { items = (await ctx.call('GET', '/api/v1/group-invites', { auth: member.authorization })).body.items || []; if (!items.length) await ctx.pause(500); }
        check(items.length, `${member.name} got no approval request`);
        for (const item of items) check((await ctx.call('POST', `/api/v1/group-invites/${item.id}/answer`, { auth: member.authorization, body: { decision: 'allow' } })).status === 200, 'a member\'s answer');
      }
      const early = await ask(plain);
      if (Date.now() - started < MIN_WAIT_S * 1000 - 2000) check(early.body.code === 'gate_pending', `the quorum must still wait the minimum ${MIN_WAIT_S} s: ${describe(early)}`);
      await ctx.pause((MIN_WAIT_S + 1) * 1000);
      const allowed = await ask(plain);
      check(allowed.body.allow === true && allowed.body.expires_in === 0 && allowed.body.circle_binding?.id === s.binding.binding, `after the quorum and the wait the action must be allowed, uncached, naming the binding: ${describe(allowed)}`);
      checkEvidence(allowed.body.gates, s.gate);
      const reused = await ask(plain);
      check(reused.body.allow === false, `an approval must be used once: ${describe(reused)}`);
    }
  }
];
