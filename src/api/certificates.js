import { confirmationUntil } from '../services/credentials.js';
import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { decodeJws, publicJwk } from '../../packages/verify/src/jose.js';
import { issuerSigner } from '../../packages/verify/src/issuer.js';
import { trustedIssuerKeys } from '../services/issuer.js';
import { caCertificate, deviceCertificate, deviceUris, pem } from '../services/x509.js';
import { unseal } from '../services/sealing.js';
import { CA_ID } from './certificate-authorities.js';
import { MINUTE, DAY_SECONDS, HOUR_SECONDS } from '../utils/time.js';

export const CERT_SECONDS = Object.freeze({ min: 300, max: DAY_SECONDS, default: HOUR_SECONDS });
const caCache = new Map();

/** The CA certificate for each trusted issuer key (active key first), cached per isolate. */
async function caCertificates(env) {
  const keys = trustedIssuerKeys(env);
  const ordered = [...keys.filter(k => !k.retired), ...keys.filter(k => k.retired)];
  return Promise.all(ordered.map(async ({ kid, jwk, retired }) => {
    const id = `${kid}:${jwk.x}`;
    if (!caCache.has(id)) {
      const signer = await issuerSigner({ kid, jwk });
      caCache.set(id, { kid, retired: !!retired, signer, der: await caCertificate({ kid, publicJwk: signer.publicJwk, privateKey: signer.key }) });
    }
    return caCache.get(id);
  }));
}

/** GET /.well-known/dba-ca.pem: every issuer CA certificate, for mTLS trust stores (API Shield). */
export async function caBundle(env) {
  const cas = await caCertificates(env);
  return new Response(cas.map(ca => pem(ca.der)).join(''), { headers: { 'Content-Type': 'application/x-pem-file', 'Cache-Control': 'public, max-age=3600' } });
}

/**
 * A signer for a customer CA (task B6 CA3): its key unsealed for this request only (sealed to the
 * account and CA, src/api/certificate-authorities.js), its own subject as the issuer name.
 */
async function customerIssuer(env, account, id, issued) {
  const privateJwk = JSON.parse(new TextDecoder().decode(await unseal(env, { account, gateId: id }, issued.sealed_key)));
  const privateKey = await crypto.subtle.importKey('jwk', privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
  return { publicJwk: issued.public_jwk, privateKey, name: bytes(issued.issuer_name), ...(issued.key_id ? { keyId: bytes(issued.key_id) } : {}) };
}

/**
 * POST /api/v1/certificate (device credential + DPoP): an X.509 client certificate for the
 * presenting device's own key, valid lifetime_seconds (300–86400, default 3600) and never past
 * the credential. Charged at the token price, like an access token. With `ca` (one of the
 * account's certificate authorities, task B6), signed by that CA and never past its certificate;
 * the answer's chain_pem is the CA's chain, for the device to present after its own certificate.
 */
export async function deviceCertificateFor(request, env, auth) {
  const body = await readJson(request, 4096);
  const lifetime = body.lifetime_seconds ?? CERT_SECONDS.default;
  assert(Number.isSafeInteger(lifetime) && lifetime >= CERT_SECONDS.min && lifetime <= CERT_SECONDS.max, 'invalid_lifetime', `lifetime_seconds must be ${CERT_SECONDS.min}–${CERT_SECONDS.max}`);
  assert(body.ca === undefined || (typeof body.ca === 'string' && CA_ID.test(body.ca)), 'unknown_ca', 'ca must be the id of one of the account\'s certificate authorities (GET /api/v1/cas)', 404);
  const { payload } = auth.device;
  // The DPoP proof that authenticated this request carries the device's public key (its
  // thumbprint was checked against the credential's cnf.jkt).
  const devicePublicJwk = publicJwk(decodeJws(request.headers.get('DPoP')).header.jwk);
  const now = Date.now();
  // A certificate never outlives the credential's current confirmation, when it needs one.
  let notAfter = Math.min(now + lifetime * 1000, payload.exp * 1000, confirmationUntil(auth.device, now));
  assert(notAfter > now + MINUTE, 'credential_expiring', 'The credential expires too soon; renew it first', 409);
  let paid, issuer, ca, chain;
  if (body.ca) {
    // Checks the CA (active, audiences), charges and counts in one step on the account.
    const issued = await rpc(env.ACCOUNTS, payload.acct, 'issue-under-ca', { id: body.ca, aud: payload.aud, amount: price('token'), now });
    notAfter = Math.min(notAfter, issued.not_after);
    assert(notAfter > now + MINUTE, 'ca_expired', 'The certificate authority\'s certificate expires within a minute: upload a renewed one', 409);
    paid = issued; issuer = await customerIssuer(env, payload.acct, body.ca, issued);
    chain = issued.chain; ca = chain.slice(0, chain.indexOf('-----END CERTIFICATE-----') + 26);
  } else {
    paid = await rpc(env.ACCOUNTS, payload.acct, 'charge', { kind: 'token', amount: price('token'), aggregate: true, now });
    const [active] = await caCertificates(env);
    issuer = { kid: active.kid, publicJwk: active.signer.publicJwk, privateKey: active.signer.key }; ca = pem(active.der);
  }
  const issued = await deviceCertificate({ devicePublicJwk, payload, notBefore: now - MINUTE, notAfter, issuer });
  return {
    certificate: pem(issued.der), ca, ...(chain ? { chain_pem: chain, ca_id: body.ca } : {}), serial: issued.serial,
    not_before: new Date(now - MINUTE).toISOString(), not_after: new Date(notAfter).toISOString(),
    subject: payload.sub, uris: deviceUris(payload), cost_microdollars: paid.charged, balance_microdollars: paid.balance_microdollars
  };
}
