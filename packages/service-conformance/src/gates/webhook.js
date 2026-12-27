// Gate requests to a webhook gate (spec/events.md §6, spec/credential.md §8): the suite runs the
// owner's approval service on loopback, registers it as a gate, and plays the relying site that
// asks POST /api/v1/authorize about a device whose grant requires that gate.
//
// A service in local mode accepts an http loopback URL for a webhook gate. Against a deployed
// service the adapter's optional gateUrl(ctx, localUrl) gives a public https URL that reaches the
// suite's service (a tunnel); without one these cases cannot run there (spec/service-conformance.md §3).
import { createServer } from 'node:http';
import { generateKeyPair, exportPublicJwk, signJws, decodeJws, verifyJws, createProof, sha256b64u } from '../../../verify/src/index.js';
import { check, describe } from '../context.js';
import { newDevice, enrollAndApprove } from '../device.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Wait (real time, and the target's background work) until `found()` returns something. */
async function waitFor(ctx, found, what, seconds = 60) {
  for (let i = 0; i < seconds * 5; i++) {
    const value = await found();
    if (value) return value;
    await sleep(200);
    if (i % 10 === 9) await ctx.pause(2000);
  }
  check(false, `timed out after ${seconds} s waiting for ${what}`);
}

/** The owner's approval service: records every message and answers with `reply(payload)`. */
async function startService(ctx) {
  const seen = [];
  const service = { seen, reply: () => ({ status: 200, body: { decision: 'allow' } }) };
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const jws = Buffer.concat(chunks).toString();
    let decoded = null; try { decoded = decodeJws(jws); } catch { /* recorded as unreadable */ }
    const message = { method: req.method, contentType: req.headers['content-type'], userAgent: req.headers['user-agent'], jws, header: decoded?.header, payload: decoded?.payload };
    seen.push(message);
    const { status, body } = service.reply(message.payload || {});
    res.writeHead(status, body ? { 'Content-Type': 'application/json' } : {});
    res.end(body ? JSON.stringify(body) : undefined);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const local = `http://127.0.0.1:${server.address().port}/gate`;
  service.url = ctx.adapter.gateUrl ? await ctx.adapter.gateUrl(ctx, local) : local;
  service.port = server.address().port;
  service.close = () => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
  return service;
}

/** Check a message DBA sent the gate: headers, signature by an issuer key, and common claims. */
async function checkMessage(ctx, message, type, { gate, account }) {
  check(message.method === 'POST' && /^application\/jwt/.test(message.contentType || ''), `a gate message must be a POST of application/jwt, got ${message.method} ${message.contentType}`);
  check(message.userAgent === 'devicebasedauth.org-gates/1', `a gate message must say User-Agent devicebasedauth.org-gates/1, got ${message.userAgent}`);
  check(message.header?.typ === 'dba-gate+jwt' && message.header.alg === 'ES256', `a gate message must be an ES256 JWS with typ dba-gate+jwt: ${JSON.stringify(message.header)}`);
  const keys = (await ctx.call('GET', '/.well-known/jwks.json')).body.keys;
  const key = keys.find(k => k.kid === message.header.kid);
  check(key, `a gate message's kid ${message.header.kid} is not in the issuer's JWKS`);
  let verified = false; try { verified = !!await verifyJws(message.jws, key); } catch { verified = false; }
  check(verified, 'a gate message does not verify with the issuer key it names');
  const issuer = (await ctx.call('GET', '/.well-known/openid-configuration')).body.issuer;
  const p = message.payload;
  check(p.iss === issuer && p.aud === gate.url && p.type === type && p.account === account && p.gate === gate.id, `a ${type} message has the wrong iss, aud, type, account or gate: ${JSON.stringify(p)}`);
  check(Number.isSafeInteger(p.iat) && Number.isSafeInteger(p.exp) && p.exp > p.iat && typeof p.jti === 'string' && p.jti, `a ${type} message needs iat < exp and a jti`);
}

/**
 * An owner, their approval service registered as a webhook gate, an audience the suite speaks for
 * with an `authorize` key, and a device whose grant requires the gate.
 */
async function withGate(ctx, label, body) {
  const owner = await ctx.owner(label);
  await ctx.fund(owner, 2_000_000);
  const service = await startService(ctx);
  try {
    const answerKey = await generateKeyPair(false);
    const created = await ctx.call('POST', '/api/v1/gates', { auth: owner.authorization, body: { kind: 'webhook', label: 'Conformance approvals', url: service.url, public_jwk: await exportPublicJwk(answerKey.publicKey) } });
    check(created.status === 200 && typeof created.body.id === 'string' && created.body.url === service.url, `POST /api/v1/gates (webhook): ${describe(created)}`);
    const gate = { id: created.body.id, url: created.body.url };
    const audience = `localhost:${service.port}`;
    const namespace = `sc${ctx.run}${label}`.replace(/[^a-z0-9]/g, '').slice(0, 24);
    const registered = await ctx.call('POST', '/api/v1/audiences', { auth: owner.authorization, body: { name: audience, namespace, catalog: [{ action: `${namespace}:delete`, description: 'Delete.' }, { action: `${namespace}:write`, description: 'Write.' }] } });
    check(registered.status === 200, `POST /api/v1/audiences: ${describe(registered)}`);
    const key = await ctx.call('POST', '/api/v1/keys', { auth: owner.authorization, body: { name: 'Conformance site', scopes: ['authorize'] } });
    check(key.status === 200, `POST /api/v1/keys: ${describe(key)}`);
    const device = await newDevice();
    const require = { gates: [{ any: [gate.id], timeout_s: 300, on_timeout: 'deny' }] };
    await enrollAndApprove(ctx, owner, device, { aud: [audience], grants: [{ actions: [`${namespace}:delete`, `${namespace}:write`], require }] });
    /** The relying site asks whether the device may do `action` to `url` (with a body's hash). */
    const ask = async (action = `${namespace}:delete`, { url = `http://${audience}/things/1`, bodySha256, extra } = {}) => {
      const proof = await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential: device.credential });
      const response = await ctx.call('POST', '/api/v1/authorize', { auth: `ApiKey ${key.body.secret}`, body: { credential: device.credential, proof, request: { method: 'POST', url, ...(bodySha256 ? { body_sha256: bodySha256 } : {}) }, audience, action, extra_gates: extra } });
      check(response.status === 200 && typeof response.body.allow === 'boolean', `POST /api/v1/authorize: ${describe(response)}`);
      return response.body;
    };
    /** Ask until the gate request settles. */
    const settled = (action, options) => waitFor(ctx, async () => { const answer = await ask(action, options); return answer.code === 'gate_pending' ? null : answer; }, `${action} to settle`);
    /** A late answer, signed by `signer` (the gate's registered key by default). */
    const answer = async (request, decision, { signer = answerKey.privateKey, entry = 0, callback, evidence } = {}) => {
      const jws = await signJws({ typ: 'dba-gate-answer+jwt', alg: 'ES256' }, { gate: gate.id, request, entry, decision, iat: Math.floor(Date.now() / 1000), ...(evidence ? { evidence } : {}) }, signer);
      return ctx.call('POST', callback, { body: jws, headers: { 'Content-Type': 'application/jwt' } });
    };
    /** Evidence about `request`, signed by the gate's key. */
    const evidenceFor = (request, claims = {}) => {
      const iat = Math.floor(Date.now() / 1000);
      return signJws({ typ: 'dba-gate-evidence+jwt', alg: 'ES256' }, { kind: 'place', sub: 'witnessed-device', method: 'sound', iat, exp: iat + 600, strength: 'medium', req: request, ...claims }, answerKey.privateKey);
    };
    await body({ owner, service, gate, audience, namespace, device, ask, settled, answer, evidenceFor });
  } finally { await service.close(); }
}

const requestFor = (service, id) => service.seen.find(m => m.payload?.type === 'gate.request' && m.payload.request === id);

/** What an allowed decision says of the one gate that passed (spec/credential.md §8). */
function checkEvidence(allowed, gate) {
  const [passed] = allowed.gates || [];
  check(allowed.gates?.length === 1 && passed.kind === 'webhook' && passed.by === 'answer' && passed.gate === gate.id && passed.rule?.approvals === 1, `the allow must name the gate that passed and its rule: ${JSON.stringify(allowed.gates)}`);
  check(Number.isSafeInteger(passed.opened_at) && passed.settled_at >= passed.opened_at && passed.settled_at < 1e11, `opened_at and settled_at must be Unix seconds, in order: ${JSON.stringify(passed)}`);
  check(!JSON.stringify(allowed).includes('Conformance approvals'), 'the allow must not contain the label the owner gave the gate');
}

export const cases = [
  {
    id: 'gates.webhook.test', spec: 'spec/events.md §6',
    title: 'Testing a webhook gate sends a signed gate.test and reports the answer, deciding nothing',
    async run(ctx) {
      await withGate(ctx, 'gtest', async ({ owner, service, gate }) => {
        const tested = await ctx.call('POST', `/api/v1/gates/${gate.id}/test`, { auth: owner.authorization });
        check(tested.status === 200 && tested.body.delivered === true && tested.body.status === 200 && tested.body.decision === 'allow', `POST /api/v1/gates/{id}/test must report the service's answer: ${describe(tested)}`);
        const message = service.seen.find(m => m.payload?.type === 'gate.test');
        check(message, 'the service got no gate.test');
        await checkMessage(ctx, message, 'gate.test', { gate, account: message.payload.account });
        check(message.payload.exp - message.payload.iat === 60, `gate.test: exp must be a minute after iat, got ${message.payload.exp - message.payload.iat} s`);
        for (const absent of ['request', 'entry', 'callback', 'action', 'device']) check(!(absent in message.payload), `gate.test must not carry ${absent}`);
      });
    }
  },
  {
    id: 'gates.webhook.request', spec: 'spec/events.md §6; spec/credential.md §8',
    title: 'A gated use is pending until the gate answers at once with allow; the gate.request names who asks for what',
    async run(ctx) {
      await withGate(ctx, 'greq', async ({ service, gate, audience, namespace, device, ask, settled }) => {
        const pending = await ask();
        check(pending.allow === false && pending.code === 'gate_pending', `a gated use must be gate_pending first, got ${JSON.stringify(pending)}`);
        const request = pending.gate_request;
        check(request && typeof request.id === 'string' && Number.isSafeInteger(request.retry_after) && Number.isSafeInteger(request.deadline), `gate_pending needs gate_request { id, retry_after, deadline }: ${JSON.stringify(request)}`);
        const message = await waitFor(ctx, () => requestFor(service, request.id), 'the gate.request');
        await checkMessage(ctx, message, 'gate.request', { gate, account: message.payload.account });
        const p = message.payload;
        check(p.entry === 0 && /^\d{2}$/.test(p.number) && p.exp === request.deadline, `gate.request: entry 0, a two-digit number and exp equal to the deadline: ${JSON.stringify(p)}`);
        check(p.action === `${namespace}:delete` && p.audience === audience && p.on_timeout === 'deny', `gate.request: action, audience and on_timeout as asked: ${JSON.stringify(p)}`);
        check(p.device && typeof p.device.id === 'string' && p.device.name === 'Conformance device', `gate.request: the device's id and name: ${JSON.stringify(p.device)}`);
        check(typeof p.callback === 'string' && /^https?:\/\//.test(p.callback), 'gate.request: a callback URL');
        check(p.device.id === JSON.parse(Buffer.from(device.credential.split('.')[1], 'base64url')).sub, 'gate.request: device.id must be the credential\'s sub');
        const allowed = await settled();
        check(allowed.allow === true, `after the gate allowed, the use must be allowed: ${JSON.stringify(allowed)}`);
        checkEvidence(allowed, gate);
      });
    }
  },
  {
    id: 'gates.webhook.callback', spec: 'spec/events.md §6',
    title: 'A gate that answers later signs its answer; forged and repeated answers are refused, and a deny denies',
    async run(ctx) {
      await withGate(ctx, 'gcb', async ({ service, namespace, ask, settled, answer }) => {
        service.reply = () => ({ status: 202 });
        const pending = await ask(`${namespace}:write`);
        check(pending.code === 'gate_pending', `a gated use must be gate_pending first, got ${JSON.stringify(pending)}`);
        const message = await waitFor(ctx, () => requestFor(service, pending.gate_request.id), 'the gate.request');
        const { callback, request } = message.payload;
        await sleep(300);
        check((await ask(`${namespace}:write`)).code === 'gate_pending', 'a 202 must leave the request pending');
        const stranger = await generateKeyPair(false);
        const forged = await answer(request, 'allow', { signer: stranger.privateKey, callback });
        check(forged.status === 403, `an answer signed by another key must be refused with 403, got ${describe(forged)}`);
        const denied = await answer(request, 'deny', { callback });
        check(denied.status >= 200 && denied.status < 300, `the signed late answer must be accepted: ${describe(denied)}`);
        const again = await answer(request, 'allow', { callback });
        check(again.status === 409, `a second answer to a settled entry must be refused with 409, got ${describe(again)}`);
        const decided = await settled(`${namespace}:write`);
        check(decided.allow === false && decided.code === 'gate_denied', `after the gate denied, the use must be gate_denied: ${JSON.stringify(decided)}`);
      });
    }
  },
  {
    id: 'gates.webhook.evidence', spec: 'spec/events.md §6 (evidence)',
    title: 'Evidence in a gate\'s answer reaches the site unchanged; evidence about another request, or with other claims, refuses the answer',
    async run(ctx) {
      await withGate(ctx, 'gev', async ({ service, ask, settled, answer, evidenceFor }) => {
        service.reply = () => ({ status: 202 });
        const pending = await ask();
        check(pending.code === 'gate_pending', `a gated use must be gate_pending first, got ${JSON.stringify(pending)}`);
        const { callback, request } = (await waitFor(ctx, () => requestFor(service, pending.gate_request.id), 'the gate.request')).payload;
        for (const [what, bad] of [['about another request', await evidenceFor('gtr_another')], ['with a claim that is not listed', await evidenceFor(request, { lat: 1 })]]) {
          const refused = await answer(request, 'allow', { callback, evidence: [bad] });
          check(refused.status === 400 && refused.body.code === 'invalid_evidence', `an answer with evidence ${what} must be refused with 400 invalid_evidence, got ${describe(refused)}`);
        }
        const evidence = [await evidenceFor(request)];
        const taken = await answer(request, 'allow', { callback, evidence });
        check(taken.status === 200, `an answer with sound evidence must be accepted: ${describe(taken)}`);
        const allowed = await settled();
        check(allowed.allow === true && JSON.stringify(allowed.gates?.[0]?.evidence) === JSON.stringify(evidence), `the allow must carry the evidence as the gate sent it: ${JSON.stringify(allowed)}`);
      });
    }
  },
  {
    id: 'gates.extra', spec: 'spec/credential.md §8 (more proof for one request)',
    title: 'extra_gates adds what the grant does not already ask, beside it, and refuses what the account has no gate for',
    async run(ctx) {
      await withGate(ctx, 'gextra', async ({ owner, service, ask }) => {
        service.reply = () => ({ status: 202 });
        const missing = await ask(undefined, { extra: [{ kinds: ['circle'], approvals: 2 }] });
        check(missing.code === 'extra_gate_missing' && JSON.stringify(missing.missing) === '[0]' && !missing.gate_request, `an account without a circle must be refused with extra_gate_missing and missing [0], and nobody asked: ${JSON.stringify(missing)}`);
        const own = await ask(undefined, { extra: [{ kinds: ['webhook'] }] });
        check(own.code === 'gate_pending' && !own.gate_requests, `a requirement the grant's gate meets must add nothing: ${JSON.stringify(own)}`);
        const extra = [{ kinds: ['owner'] }];
        const both = await ask(undefined, { extra });
        check(both.gate_request?.id === own.gate_request.id && both.gate_requests?.length === 2, `the added request must stand beside the grant's own: ${JSON.stringify(both)}`);
        check(JSON.stringify(both.extra_gates) === JSON.stringify(extra), `the answer must repeat extra_gates: ${JSON.stringify(both.extra_gates)}`);
        const denied = await ctx.call('POST', `/api/v1/gate-requests/${both.gate_requests[1].id}/answer`, { auth: owner.authorization, body: { gate: 'owner', decision: 'deny' } });
        check(denied.status === 200, `the owner answers the added request: ${describe(denied)}`);
        const refused = await ask();
        check(refused.allow === false && refused.code === 'gate_denied', `the refusal must stand when asked again without extra_gates: ${JSON.stringify(refused)}`);
      });
    }
  },
  {
    id: 'gates.webhook.binding', spec: 'spec/events.md §6 (http)',
    title: 'A gate request bound to a request body tells the gate its method, URL and hash; another body is another gate request',
    async run(ctx) {
      await withGate(ctx, 'gbind', async ({ service, audience, ask }) => {
        service.reply = () => ({ status: 202 });
        const url = `http://${audience}/things/2`;
        const hash = await sha256b64u('{"delete":true}');
        const first = await ask(undefined, { url, bodySha256: hash });
        check(first.code === 'gate_pending', `a gated use must be gate_pending first, got ${JSON.stringify(first)}`);
        const message = await waitFor(ctx, () => requestFor(service, first.gate_request.id), 'the gate.request');
        check(JSON.stringify(message.payload.http) === JSON.stringify({ method: 'POST', url, body_sha256: hash }), `gate.request: http must be { method, url, body_sha256 }, got ${JSON.stringify(message.payload.http)}`);
        const same = await ask(undefined, { url, bodySha256: hash });
        check(same.gate_request?.id === first.gate_request.id, 'asking again about the same body must wait on the same gate request');
        const other = await ask(undefined, { url, bodySha256: await sha256b64u('{"delete":false}') });
        check(other.code === 'gate_pending' && other.gate_request.id !== first.gate_request.id, `another body must open another gate request, got ${JSON.stringify(other)}`);
      });
    }
  }
];
