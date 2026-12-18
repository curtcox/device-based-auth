// Device credentials end to end (spec/credential.md): enrollment, approval by the owner, the
// credential a relying site verifies, DPoP-bound requests, and revocation a relying site sees.
import { createVerifier, createProof, inspectCredential } from '../../../verify/src/index.js';
import { check, checkError, describe } from '../context.js';
import { newDevice, enrollmentRequest, enrollAndApprove, deviceCall, signedHeaders } from '../device.js';

const GRANTS = [{ actions: ['dba:credentials:read'] }];

/** A relying-site verifier for devicebasedauth.org that fetches through the suite's fetch. */
async function verifierFor(ctx) {
  const issuer = (await ctx.call('GET', '/.well-known/openid-configuration')).body.issuer;
  return createVerifier({ issuer, audience: 'devicebasedauth.org', fetch: (url, init) => ctx.fetch(String(url), init), statusTtl: 0, replay: false });
}

/** An owner with money and an approved device, shared by the cases that need one. */
async function enrolled(ctx, label) {
  const owner = await ctx.owner(label);
  await ctx.fund(owner, 1_000_000);
  const device = await newDevice();
  const steps = await enrollAndApprove(ctx, owner, device, { grants: GRANTS });
  return { owner, device, ...steps };
}

export const cases = [
  {
    id: 'rest.devices.enroll', spec: 'spec/credential.md; frontend/docs/index.html (enrollment)',
    title: 'Enrollment: start, poll while pending, approve as the owner, collect a credential that verifies',
    async run(ctx) {
      const owner = await ctx.owner('enroll');
      await ctx.fund(owner, 1_000_000);
      const device = await newDevice();
      const start = await ctx.call('POST', '/api/v1/enrollments', { body: { request: await enrollmentRequest(device, { aud: ['devicebasedauth.org'], grants: GRANTS, device: { name: 'Conformance', kind: 'cli' } }) } });
      check(start.status === 200, `POST /api/v1/enrollments: ${describe(start)}`);
      for (const field of ['enrollment_id', 'request', 'approval_url', 'poll_url']) check(typeof start.body[field] === 'string' && start.body[field], `POST /api/v1/enrollments: ${field} must be a non-empty string`);
      check(Number.isSafeInteger(start.body.interval) && start.body.interval > 0, 'POST /api/v1/enrollments: interval must be a positive integer (seconds)');
      check(new URL(start.body.approval_url).hash.slice(1) === start.body.request, 'POST /api/v1/enrollments: approval_url must carry the request in its fragment');
      const pending = await ctx.call('GET', start.body.poll_url);
      check(pending.status === 200 && pending.body.status === 'pending' && !pending.body.credential, `polling before approval: ${describe(pending)}`);
      const described = await ctx.call('POST', '/api/v1/enrollments/describe', { body: { request: start.body.request } });
      check(described.status === 200, `POST /api/v1/enrollments/describe: ${describe(described)}`);
      const approve = await ctx.call('POST', '/api/v1/enrollments/approve', { auth: owner.authorization, body: { request: start.body.request } });
      check(approve.status === 200 && approve.body.status === 'approved', `POST /api/v1/enrollments/approve: ${describe(approve)}`);
      const poll = await ctx.call('GET', start.body.poll_url);
      check(poll.status === 200 && poll.body.status === 'approved' && typeof poll.body.credential === 'string', `polling after approval: ${describe(poll)}`);
      const verified = await (await verifierFor(ctx)).verify(poll.body.credential);
      const { payload } = verified;
      check(payload.cnf?.jkt === device.jkt, 'the credential is not bound to the device key (cnf.jkt)');
      check(payload.aud.includes('devicebasedauth.org'), 'the credential lacks the requested audience');
      check(JSON.stringify(payload.grants.map(grant => grant.actions)) === JSON.stringify(GRANTS.map(grant => grant.actions)), `the credential's grants differ from those requested: ${JSON.stringify(payload.grants)}`);
      check(typeof payload.acct === 'string' && typeof payload.cid === 'string', 'the credential needs acct and cid');
      const again = await ctx.call('POST', '/api/v1/enrollments/approve', { auth: owner.authorization, body: { request: start.body.request } });
      check(again.status >= 400 && again.status < 500, `approving the same enrollment twice must be refused, got ${describe(again)}`);
    }
  },
  {
    id: 'rest.devices.dpop', spec: 'spec/credential.md (DPoP); RFC 9449',
    title: 'A device credential works only with a fresh DPoP proof for this method and URL',
    async run(ctx) {
      const { device } = await enrolled(ctx, 'dpop');
      const whoami = await deviceCall(ctx, device, 'GET', '/api/v1/whoami');
      check(whoami.status === 200 && whoami.body.kind === 'device' && whoami.body.cid === inspectCredential(device.credential).payload.cid, `GET /api/v1/whoami as the device: ${describe(whoami)}`);
      checkError(await ctx.call('GET', '/api/v1/whoami', { auth: `DBA ${device.credential}` }), 401, 'proof_required', 'a credential without a proof');
      // A proof made for another URL, or another method.
      const elsewhere = await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'GET', url: ctx.url('/api/v1/devices'), credential: device.credential });
      checkError(await ctx.call('GET', '/api/v1/whoami', { headers: { Authorization: `DBA ${device.credential}`, DPoP: elsewhere } }), 401, null, 'a proof for another URL');
      const posted = await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url: ctx.url('/api/v1/whoami'), credential: device.credential });
      checkError(await ctx.call('GET', '/api/v1/whoami', { headers: { Authorization: `DBA ${device.credential}`, DPoP: posted } }), 401, null, 'a proof for another method');
      // A proof signed by another key.
      const stranger = await newDevice();
      const foreign = await createProof({ privateKey: stranger.privateKey, publicJwk: stranger.publicJwk, method: 'GET', url: ctx.url('/api/v1/whoami'), credential: device.credential });
      checkError(await ctx.call('GET', '/api/v1/whoami', { headers: { Authorization: `DBA ${device.credential}`, DPoP: foreign } }), 401, null, 'a proof signed by another key');
      // The same proof twice: the second is a replay.
      let headers = await signedHeaders(ctx, device, 'GET', '/api/v1/whoami');
      let first = await ctx.call('GET', '/api/v1/whoami', { headers });
      if (first.status === 401 && first.body?.code === 'use_dpop_nonce') {
        headers = await signedHeaders(ctx, device, 'GET', '/api/v1/whoami', { nonce: first.headers.get('DPoP-Nonce') });
        first = await ctx.call('GET', '/api/v1/whoami', { headers });
      }
      check(first.status === 200, `a fresh proof: ${describe(first)}`);
      checkError(await ctx.call('GET', '/api/v1/whoami', { headers }), 401, 'replayed_proof', 'the same proof sent again');
    }
  },
  {
    id: 'rest.devices.scope', spec: 'spec/evaluation.md; frontend/openapi.json (x-access)',
    title: 'A device may call only what its dba: grants allow',
    async run(ctx) {
      const { device } = await enrolled(ctx, 'devscope');
      const allowed = await deviceCall(ctx, device, 'GET', '/api/v1/credentials');
      check(allowed.status === 200 && Array.isArray(allowed.body.items), `GET /api/v1/credentials with dba:credentials:read: ${describe(allowed)}`);
      checkError(await deviceCall(ctx, device, 'GET', '/api/v1/transactions'), 403, null, 'GET /api/v1/transactions without dba:transactions:read');
      checkError(await deviceCall(ctx, device, 'GET', '/api/v1/keys'), 403, null, 'GET /api/v1/keys (a session route) from a device without dba:session');
    }
  },
  {
    id: 'rest.devices.revoke', spec: 'spec/credential.md (status lists); PRINCIPLES.md §10.2',
    title: 'A device revokes itself: the service refuses it, and its status list says so to relying sites',
    async run(ctx) {
      const { device } = await enrolled(ctx, 'revoke');
      const verifier = await verifierFor(ctx);
      await verifier.verify(device.credential);
      const revoked = await deviceCall(ctx, device, 'POST', '/api/v1/self/revoke');
      check(revoked.status === 200, `POST /api/v1/self/revoke: ${describe(revoked)}`);
      checkError(await deviceCall(ctx, device, 'GET', '/api/v1/whoami'), 401, 'revoked', 'the revoked credential');
      // Revocations are published within 60 seconds (spec/credential.md §7); the list is served
      // with a 60-second cache, so a relying site sees it within two minutes at most.
      let error = null;
      for (let waited = 0; waited <= 125_000; waited += 5_000) {
        error = null;
        try { await verifier.verify(device.credential); } catch (caught) { error = caught; }
        if (error) break;
        await ctx.pause(5_000);
      }
      check(error?.code === 'revoked', `a relying site verifying the revoked credential: expected revoked, got ${error ? error.code : 'a credential that still verifies after two minutes'}`);
    }
  }
];
