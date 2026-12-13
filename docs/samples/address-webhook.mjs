// An address webhook (task B10 N6): your own service that says which network addresses may act.
// A grant names it in net.client.addresses.webhook; during an online decision (/authorize),
// when the grant's other address sources do not allow the caller's address, devicebasedauth.org
// POSTs it a signed check (typ dba-addrcheck+jwt, signed with the issuer key from the JWKS) and
// waits at most 3 seconds for a JWS signed with this service's key (typ dba-addrcheck-answer+jwt):
// { jti, allow, cache_s }. Anything else, or nothing, denies. Spec: spec/events.md §6a.
// Node 22+, no dependencies beyond the verify library.
import { createServer } from 'node:http';
import { decodeJws, verifyJws, generateKeyPair, exportPublicJwk, signJws } from '@devicebasedauth/verify';

/**
 * Start the service. `allow(check)` returns true or false for `check.addr` (and may look at
 * `check.account`, `check.audience`, `check.action`). Register `url` and `publicJwk` as the gate:
 *   POST /api/v1/gates { kind: "webhook", purpose: "address", label, url, public_jwk }
 */
export async function startAddressService({ origin = 'https://devicebasedauth.org', port = 0, host = '127.0.0.1', allow, cacheSeconds = 60 }) {
  // The key this service signs answers with. Keep it (and register its public half) for good in a
  // real service; this sample makes a fresh one each run.
  const { privateKey, publicKey } = await generateKeyPair(true);
  const publicJwk = await exportPublicJwk(publicKey);
  let jwks = null;
  const seen = [];

  async function verify(jws) {
    const { header, payload } = decodeJws(jws);
    if (header.typ !== 'dba-addrcheck+jwt') throw new Error(`unexpected typ ${header.typ}`);
    jwks ??= await (await fetch(`${origin}/.well-known/jwks.json`)).json();
    const key = jwks.keys.find(k => k.kid === header.kid);
    if (!key || !await verifyJws(jws, key)) throw new Error('signature does not verify');
    if (payload.iss !== origin) throw new Error(`unexpected issuer ${payload.iss}`);
    if (payload.aud !== url) throw new Error('this check is for another service');
    if (payload.exp * 1000 < Date.now()) throw new Error('this check has expired');
    return payload;
  }

  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    let check;
    try { check = await verify(Buffer.concat(chunks).toString().trim()); }
    catch (error) { res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: error.message })); return; }
    seen.push(check);
    const answer = await signJws({ typ: 'dba-addrcheck-answer+jwt' }, { jti: check.jti, allow: await allow(check) === true, cache_s: cacheSeconds }, privateKey);
    res.writeHead(200, { 'Content-Type': 'application/jwt' }).end(answer);
  });
  await new Promise(resolve => server.listen(port, host, resolve));
  const url = `http://localhost:${server.address().port}/dba-address`;
  return { url, publicJwk, seen, close: () => server.close() };
}
