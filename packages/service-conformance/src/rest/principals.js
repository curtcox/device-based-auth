// Devices as principals (spec/grantors.md, home-links.md, device-sign-in.md, roles.md): who may grant a
// site's actions, whose device it is, devices that sign in as themselves, and roles.
import { b64u, createVerifier, decodeJws, sha256b64u } from '../../../verify/src/index.js';
import { check, checkError, describe } from '../context.js';
import { deviceCall, enrollAndApprove, enrollmentRequest, newDevice } from '../device.js';

const CALLBACK = 'http://localhost:7000/callback';

/** A site of its own for one case, and two owners with money; null when the adapter cannot make sites. */
async function setUp(ctx, label, settings) {
  if (!ctx.adapter.siteName) return null;
  const [alice, bob] = [await ctx.owner(`${label}a`), await ctx.owner(`${label}b`)];
  for (const owner of [alice, bob]) await ctx.fund(owner, 1_000_000);
  const namespace = `${label}${ctx.run}`.toLowerCase(); const name = await ctx.adapter.siteName(ctx, namespace);
  const catalog = ['sign-in', 'login:request'].map(a => ({ action: `${namespace}:${a}`, description: a }));
  const made = await ctx.call('POST', '/api/v1/audiences', { auth: alice.authorization, body: { name, namespace, catalog, redirect_uris: [CALLBACK], ...settings } });
  check(made.status === 200, `POST /api/v1/audiences: ${describe(made)}`);
  return { alice, bob, name, signIn: `${namespace}:sign-in`, ask: `${namespace}:login:request` };
}
const NO_SITES = { skipped: 'the adapter cannot register a site (siteName)' };
const payloadOf = device => decodeJws(device.credential).payload;

async function verifierFor(ctx, audience) {
  const issuer = (await ctx.call('GET', '/.well-known/openid-configuration')).body.issuer;
  return { issuer, verifier: createVerifier({ issuer, audience, fetch: (url, init) => ctx.fetch(String(url), init), statusTtl: 0, replay: false }) };
}

/** The device's side of one sign-in: { claims } or { denied }. */
async function signIn(ctx, device, site) {
  const secret = b64u(crypto.getRandomValues(new Uint8Array(32)));
  const body = { client_id: site.name, redirect_uri: CALLBACK, response_type: 'code', scope: 'openid', state: 'state1', nonce: 'nonce1', code_challenge: await sha256b64u(secret), code_challenge_method: 'S256' };
  const asked = await deviceCall(ctx, device, 'POST', '/api/v1/device-sign-in', { body });
  check(asked.status === 200 && typeof asked.body.redirect === 'string', `POST /api/v1/device-sign-in: ${describe(asked)}`);
  const back = new URL(asked.body.redirect);
  check(`${back.origin}${back.pathname}` === CALLBACK && back.searchParams.get('state') === 'state1', `device sign-in must lead back to redirect_uri with state: ${asked.body.redirect}`);
  const code = back.searchParams.get('code');
  if (!code) return { denied: asked.body.denied, error: back.searchParams.get('error') };
  const form = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: CALLBACK, client_id: site.name, code_verifier: secret }).toString();
  const exchange = () => ctx.call('POST', '/oauth/token', { body: form, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  const token = await exchange();
  check(token.status === 200 && typeof token.body.id_token === 'string', `POST /oauth/token: ${describe(token)}`);
  check((await exchange()).status === 400, 'a sign-in code must work once');
  return { claims: decodeJws(token.body.id_token).payload };
}

export const cases = [
  {
    id: 'rest.principals.grantors', spec: 'spec/grantors.md; spec/home-links.md (invitations)',
    title: 'Only the accounts a site accepts can grant its actions; an invitation is approved only by the account that made it',
    async run(ctx) {
      const site = await setUp(ctx, 'grant', { grantable_by: 'owner' }); if (!site) return NO_SITES;
      const record = await ctx.call('GET', `/api/v1/audiences/${site.name}`);
      check(record.body.grantable_by === 'owner', `the public audience record must show grantable_by: ${describe(record)}`);
      const offer = { aud: [site.name], grants: [{ actions: [site.signIn] }] };
      checkError(await ctx.call('POST', '/api/v1/invitations', { auth: site.bob.authorization, body: offer }), 403, 'grantor_not_accepted', 'an account the site does not accept offering its actions');
      const invited = await ctx.call('POST', '/api/v1/invitations', { auth: site.alice.authorization, body: offer });
      check(invited.status === 200 && typeof invited.body.invitation === 'string', `POST /api/v1/invitations: ${describe(invited)}`);

      const device = await newDevice(); const { invitation } = invited.body;
      const wider = await ctx.call('POST', '/api/v1/enrollments', { body: { request: await enrollmentRequest(device, { invitation, grants: [{ actions: [site.signIn, site.ask] }], device: { name: 'Wider', kind: 'cli' } }) } });
      checkError(wider, 400, 'invalid_invitation', 'asking for more than the invitation offers');
      const start = await ctx.call('POST', '/api/v1/enrollments', { body: { request: await enrollmentRequest(device, { invitation, device: { name: 'Invited', kind: 'cli' } }) } });
      check(start.status === 200, `enrolling with an invitation: ${describe(start)}`);
      const approve = owner => ctx.call('POST', '/api/v1/enrollments/approve', { auth: owner.authorization, body: { request: start.body.request } });
      const stranger = await approve(site.bob);
      check(stranger.status >= 400 && stranger.status < 500, `another account approved an invited device: ${describe(stranger)}`);
      const approved = await approve(site.alice); check(approved.status === 200, `the inviting account approving: ${describe(approved)}`);
      device.credential = (await ctx.call('GET', start.body.poll_url)).body.credential;
      const payload = (await (await verifierFor(ctx, site.name)).verifier.verify(device.credential)).payload;
      check(JSON.stringify(payload.grants.map(g => g.actions)) === JSON.stringify([[site.signIn]]), `the credential must grant exactly what was offered: ${JSON.stringify(payload.grants)}`);
      check(payload.home === undefined, 'a device that links no home must not be given one');
    }
  },
  {
    id: 'rest.principals.home', spec: 'spec/home-links.md; spec/device-key-ids.md',
    title: 'A device keeps its key id in every account, names its home only when it asks to, and its home can end what it holds',
    async run(ctx) {
      const site = await setUp(ctx, 'home'); if (!site) return NO_SITES;
      const device = await newDevice();
      await enrollAndApprove(ctx, site.bob, device, { name: 'Laptop' });
      const home = payloadOf(device); const prior = device.credential;
      check(/^dk_[\w-]{43}$/.test(home.dk), `a credential must carry the device key id dk: ${home.dk}`);
      const start = await ctx.call('POST', '/api/v1/enrollments', { body: { request: await enrollmentRequest(device, { aud: [site.name], grants: [{ actions: [site.signIn] }], prior_credential: prior, link_home: true, device: { name: 'Guest', kind: 'cli' } }) } });
      check(start.status === 200, `enrolling with link_home: ${describe(start)}`);
      const approved = await ctx.call('POST', '/api/v1/enrollments/approve', { auth: site.alice.authorization, body: { request: start.body.request } });
      check(approved.status === 200, `approving a linked device: ${describe(approved)}`);
      device.credential = (await ctx.call('GET', start.body.poll_url)).body.credential;
      const there = payloadOf(device);
      check(there.dk === home.dk, 'the same device must have the same dk in another account');
      check(there.home?.acct === home.acct && there.home.name === 'Laptop' && there.acct !== home.acct, `home must name the prior credential's account and its name for the device: ${JSON.stringify(there.home)}`);
      const held = await ctx.call('GET', '/api/v1/held', { auth: site.bob.authorization });
      check(held.body.items?.some(i => i.cid === there.cid && i.acct === there.acct && i.dk === home.dk), `GET /api/v1/held must list it: ${describe(held)}`);
      const path = `/api/v1/held/${there.acct}/${there.cid}`;
      check((await ctx.call('DELETE', path, { auth: site.alice.authorization })).status === 404, 'only the home account may give up what its device holds');
      const gone = await ctx.call('DELETE', path, { auth: site.bob.authorization }); check(gone.status === 200, `DELETE ${path}: ${describe(gone)}`);
      const { verifier } = await verifierFor(ctx, site.name); let code = 'still verifies';
      for (let waited = 0; waited <= 120 && code === 'still verifies'; waited += 5) { if (waited) await ctx.pause(5000); try { await verifier.verify(device.credential); } catch (error) { code = error.code; } }
      check(code === 'revoked', `two minutes after its home gave it up, the credential: ${code}`);
    }
  },
  {
    id: 'rest.principals.sign-in', spec: 'spec/device-sign-in.md',
    title: 'A site that signs devices in gets each device as its own user, and only devices granted sign-in',
    async run(ctx) {
      const site = await setUp(ctx, 'sign', { sign_in_subject: 'device' }); if (!site) return NO_SITES;
      const let_in = async (owner, device, action) => { await enrollAndApprove(ctx, owner, device, { aud: [site.name], grants: [{ actions: [action] }] }); return device; };
      const laptop = await let_in(site.alice, await newDevice(), site.signIn);
      const { claims } = await signIn(ctx, laptop, site);
      check(/^pds_[\w-]{43}$/.test(claims.sub), `sub must be pds_ and 43 characters: ${claims.sub}`);
      check(claims.aud === site.name && claims.nonce === 'nonce1' && claims.acct === payloadOf(laptop).acct && claims.cid === payloadOf(laptop).cid, `the ID token's aud, nonce, acct and cid: ${JSON.stringify(claims)}`);
      check((await signIn(ctx, laptop, site)).claims.sub === claims.sub, 'the same device must be the same user');
      check((await signIn(ctx, await let_in(site.alice, await newDevice(), site.signIn), site)).claims.sub !== claims.sub, 'another device of the same account must be another user');
      check((await signIn(ctx, await let_in(site.bob, laptop, site.signIn), site)).claims.sub === claims.sub, 'the same device let in by another account must be the same user');
      const phone = await signIn(ctx, await let_in(site.alice, await newDevice(), site.ask), site);
      check(phone.error === 'access_denied' && phone.denied === 'forbidden', `a device without sign-in must be refused: ${JSON.stringify(phone)}`);
    }
  },
  {
    id: 'rest.principals.roles', spec: 'spec/roles.md',
    title: 'A role refuses devices beyond its limit, is published signed, and drops a removed device',
    async run(ctx) {
      const owner = await ctx.owner('roles'); await ctx.fund(owner, 1_000_000); const auth = owner.authorization;
      const [one, two] = [await newDevice(), await newDevice()];
      for (const device of [one, two]) await enrollAndApprove(ctx, owner, device);
      const [a, b] = [payloadOf(one).dk, payloadOf(two).dk];
      const made = await ctx.call('POST', '/api/v1/roles', { auth, body: { name: 'Conformance', members: [a] } });
      check(made.status === 200 && /^role_[A-Za-z0-9]{8,64}$/.test(made.body.id), `POST /api/v1/roles: ${describe(made)}`);
      const read = await ctx.call('GET', `/api/v1/roles/${made.body.id}`, { auth });
      check(read.body.max_members === 1 && JSON.stringify(read.body.members).includes(a), `a role holds one device unless told otherwise: ${describe(read)}`);
      const member = (method, dk) => ctx.call(method, `/api/v1/roles/${made.body.id}/members/${dk}`, { auth });
      checkError(await member('PUT', b), 409, 'role_full', 'adding to a full role');
      const { verifier } = await verifierFor(ctx, 'devicebasedauth.org');
      /** The published role as a relying site reads it, once `wanted` is what it says. */
      const published = async wanted => {
        let role;
        for (let waited = 0; waited <= 180; waited += 5) { if (waited) await ctx.pause(5000); role = await verifier.readRole(made.body.id, payloadOf(one)); if (JSON.stringify(role?.members) === JSON.stringify(wanted)) return; }
        check(false, `the published role must list ${JSON.stringify(wanted)} within three minutes; it lists ${JSON.stringify(role?.members)}`);
      };
      await published([a]);
      const removed = await member('DELETE', a); check(removed.status === 200, `removing a device: ${describe(removed)}`);
      const added = await member('PUT', b); check(added.status === 200, `adding once there is room: ${describe(added)}`);
      await published([b]);
    }
  }
];
