// The frame protocol (spec/frame.md §3, §4, §6.1, §9) as an embedder sees it, for every published
// release: the handshake, message handling, limits and the grants an embedder may not ask for.
// These need no approval, so they run against any service; consent, approval, signed requests and
// forget need a person (or an adapter that approves) and are not covered yet
// (spec/service-conformance.md §5).
import { check } from '../context.js';
import { withEmbedder } from './embedder.js';

/** "v1" was release 1.0; "v1.6" is 1.6. */
const releaseName = release => (release.includes('.') ? release.slice(1) : `${release.slice(1)}.0`);
const releases = ctx => Object.keys(ctx.frameReleases || {});
const CODES = new Set(['unknown_type', 'limit_exceeded', 'not_connected', 'forbidden_destination', 'forbidden_header', 'forbidden_action', 'consent_declined', 'enrollment_expired', 'gate_denied', 'gate_not_found', 'gate_mismatch', 'gate_timeout', 'revoked', 'storage_unavailable', 'network_error', 'response_too_large', 'aborted', 'invalid_manifest', 'invalid_confirm']);

/** The error a message gets: sends it and waits for the next `error`. */
async function errorFor(embedder, message) {
  await embedder.send(message);
  const reply = await embedder.next(m => m.type === 'error');
  check(reply, `${JSON.stringify(message).slice(0, 120)}: no error came back`);
  check(CODES.has(reply.code) && typeof reply.message === 'string', `${JSON.stringify(message).slice(0, 120)}: error ${JSON.stringify(reply)} is not one of §9's codes with a fixed message`);
  return reply;
}

const forEachRelease = async (ctx, body) => {
  check(releases(ctx).length, 'no reference frame releases to check (frontend/frame/integrity.json)');
  for (const release of releases(ctx)) await withEmbedder(ctx, release, embedder => body(embedder, release));
};

/** The grants an embedder may never ask for (§6.1), with a site the target lists as an audience. */
async function forbiddenGrants(ctx) {
  const sites = (await ctx.call('GET', '/.well-known/dba-sites.json')).body.sites;
  const site = sites.find(s => s.namespace !== 'dba' && s.openapi_url);
  const own = sites.find(s => s.namespace === 'dba');
  const audience = site.name; const ns = site.namespace; const limits = { spend_usd_per_month: 1 };
  return [
    ['a session action', [{ audience, actions: [`${ns}:session`], limits }]],
    ['a wildcard action', [{ audience, actions: [`${ns}:*`], limits }]],
    ['the service\'s own audience', [{ audience: own.name, actions: ['dba:credentials:read'], limits }]],
    ['a dba: action', [{ audience, actions: ['dba:session'], limits }]],
    ['a when condition', [{ audience, actions: [`${ns}:read`], limits, when: { days: ['mon'] } }]],
    ['no spending limit', [{ audience, actions: [`${ns}:read`] }]]
  ];
}

export const cases = [
  {
    id: 'frame.protocol.handshake', spec: 'spec/frame.md §3, §4.2', needs: 'browser',
    title: 'The frame answers the first handshake with ready, ignores a second, and starts with no credential',
    async run(ctx) {
      await forEachRelease(ctx, async (embedder, release) => {
        await embedder.send({ type: 'hello' });
        const ready = await embedder.next(m => m.type === 'ready');
        check(ready, `${release}: no ready after hello`);
        check(ready.v === 1 && ready.release === releaseName(release), `${release}: ready must say v 1 and release ${releaseName(release)}, got ${JSON.stringify(ready)}`);
        check(ready.embedder === embedder.origin, `${release}: ready.embedder must be the embedder origin ${embedder.origin}, got ${ready.embedder}`);
        check(['persistent', 'session'].includes(ready.storage), `${release}: ready.storage must be persistent or session`);
        await embedder.send({ type: 'status' });
        const status = await embedder.next(m => m.type === 'status');
        check(status && status.state === 'none', `${release}: a new embedder's status must be none, got ${JSON.stringify(status)}`);
        check((await embedder.second()).length === 0, `${release}: the frame answered a second handshake`);
      });
    }
  },
  {
    id: 'frame.protocol.messages', spec: 'spec/frame.md §4, §5.1, §5.4, §9', needs: 'browser',
    title: 'Unknown types, requests before connect and oversized or deep messages get their errors; an abort for nothing is ignored',
    async run(ctx) {
      await forEachRelease(ctx, async (embedder, release) => {
        check((await errorFor(embedder, { type: 'conformance-unknown' })).code === 'unknown_type', `${release}: an unknown type must be unknown_type`);
        const early = await errorFor(embedder, { type: 'request', id: 'early1', method: 'GET', url: 'https://cronly.org/' });
        check(early.code === 'not_connected' && early.id === 'early1', `${release}: a request before connect must be not_connected with its id, got ${JSON.stringify(early)}`);
        check((await errorFor(embedder, { type: 'request', id: 'bad id!', method: 'GET', url: 'https://cronly.org/' })).code === 'limit_exceeded', `${release}: a malformed request id must be limit_exceeded`);
        check((await errorFor(embedder, { type: 'hello', padding: 'x'.repeat(1024 * 1024 + 1) })).code === 'limit_exceeded', `${release}: a message over 1 MiB must be limit_exceeded`);
        let deep = {}; for (let i = 0; i < 20; i++) deep = { inner: deep };
        check((await errorFor(embedder, { type: 'hello', deep })).code === 'limit_exceeded', `${release}: nesting deeper than 16 levels must be limit_exceeded`);
        await embedder.send({ type: 'abort', id: 'nothing-open' });
        await embedder.send({ type: 'hello' });
        const after = await embedder.next();
        check(after?.type === 'ready', `${release}: an abort for an unknown id must be ignored, but the frame answered ${JSON.stringify(after)}`);
      });
    }
  },
  {
    id: 'frame.protocol.grants', spec: 'spec/frame.md §6.1, §10', needs: 'browser',
    title: 'connect refuses session, wildcard and dba: actions, the service\'s own audience, conditions and grants without a spending limit',
    async run(ctx) {
      const grants = await forbiddenGrants(ctx);
      await forEachRelease(ctx, async (embedder, release) => {
        for (const [what, requested] of grants) {
          const reply = await errorFor(embedder, { type: 'connect', grants: requested });
          check(reply.code === 'forbidden_action', `${release}: connect with ${what} must be forbidden_action, got ${reply.code}`);
        }
        check((await errorFor(embedder, { type: 'connect', grants: [] })).code === 'limit_exceeded', `${release}: connect with no grants must be limit_exceeded`);
        check(!(await embedder.log()).some(m => m.type === 'show'), `${release}: a refused connect must not show the panel`);
      });
    }
  },
  {
    id: 'frame.protocol.origins', spec: 'spec/frame.md §3', needs: 'browser',
    title: 'The frame stays silent for an embedder on plain http that is not a loopback host',
    async run(ctx) {
      // app.test resolves to 127.0.0.1 in the suite's browser (cli.js passes the host rule).
      for (const release of releases(ctx)) {
        await withEmbedder(ctx, release, async embedder => {
          await embedder.send({ type: 'hello' });
          const reply = await embedder.next(() => true, 1500);
          check(reply === null, `${release}: the frame answered an http://app.test embedder: ${JSON.stringify(reply)}`);
        }, { host: 'app.test' });
      }
    }
  }
];
