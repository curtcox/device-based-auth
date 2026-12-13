import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { AUDIENCE_NAME } from '../durable-objects/registry-do.js';
import { seal } from '../services/sealing.js';
import { pem } from '../services/x509.js';
import { makeCaKey, caCsr, checkCaChain, CA_CHAIN } from '../services/customer-ca.js';

const V1 = '/api/v1';
/** Customer certificate authorities (task B6 CA2, done/customer_ca_mtls.md §3). */
export const CA_ROUTES = [
  { method: 'GET', path: `${V1}/cas`, access: 'certificates:read', handler: 'cas', summary: 'List the account\'s certificate authorities (mTLS with your own PKI): state, csr, chain summary, not_after, issued count; never keys.' },
  { method: 'POST', path: `${V1}/cas`, access: 'certificates:write', handler: 'cas', billable: 'ca_create', summary: 'Make a CA: { label, subject?: { cn, o? }, audiences? }. DBA makes and seals a P-256 key and answers its PKCS#10 csr (state pending) for your root to sign (CA:TRUE, pathlen 0). Up to 10; recent sign-in.' },
  { method: 'GET', path: `${V1}/cas/:id`, access: 'certificates:read', handler: 'cas', summary: 'One certificate authority: state (pending, active, expired), csr, chain summary, delete_after.' },
  { method: 'PUT', path: `${V1}/cas/:id/certificate`, access: 'certificates:write', handler: 'cas', billable: 'ca_upload', summary: 'Upload { chain }: PEM, the signed CA certificate first, then parents (up to 5). Checked (400 ca_chain_invalid with check, not charged); the CA turns active. A later upload renews. Recent sign-in.' },
  { method: 'DELETE', path: `${V1}/cas/:id`, access: 'certificates:write', handler: 'cas', summary: 'Delete a certificate authority and destroy its key; certificates it issued expire within 24 hours. Recent sign-in.' }
];

export const CA_ID = /^ca_[A-Z0-9]{26}$/;
export const CA_INPUT = Object.freeze({ labelMax: 100, nameMax: 64, audiencesMax: 10 });
const encoder = new TextEncoder();

const text = (value, max, field, required) => {
  if (value === undefined && !required) return undefined;
  assert(typeof value === 'string' && value.trim().length >= 1 && value.trim().length <= max, 'invalid_request', `${field} must be text of 1–${max} characters`);
  return value.trim();
};

/** A create request's { label, subject: { cn, o? }, audiences } checked; cn defaults to "<label> (DBA)". */
export function cleanCaInput(body) {
  const label = text(body?.label, CA_INPUT.labelMax, 'label', true);
  const subject = body?.subject ?? {};
  assert(typeof subject === 'object' && !Array.isArray(subject), 'invalid_request', 'subject must be an object { cn, o }');
  const cn = text(subject.cn, CA_INPUT.nameMax, 'subject.cn', false) ?? `${label} (DBA)`.slice(0, CA_INPUT.nameMax);
  const o = text(subject.o, CA_INPUT.nameMax, 'subject.o', false);
  const audiences = body?.audiences ?? [];
  assert(Array.isArray(audiences) && audiences.length <= CA_INPUT.audiencesMax && audiences.every(a => typeof a === 'string' && AUDIENCE_NAME.test(a)),
    'invalid_request', `audiences must be a list of at most ${CA_INPUT.audiencesMax} audience names (lower-case domains)`);
  return { label, subject: { cn, ...(o ? { o } : {}) }, audiences: [...new Set(audiences)] };
}

/**
 * GET lists or reads the account's CAs; POST makes a CA key (sealed at once, never returned) and
 * answers its CSR; PUT checks the chain the owner's PKI signed (CPU here, in the Worker: nothing
 * is charged for a chain that is refused) and activates the CA; DELETE destroys the sealed key.
 * Changes need a recent sign-in: a CA's certificates open whatever trusts its root.
 */
export async function certificateAuthorities(route, request, env, auth) {
  const id = route.params.id;
  assert(id === undefined || CA_ID.test(id), 'unknown_ca', 'Certificate authority not found', 404);
  if (request.method === 'GET') return id ? rpc(env.ACCOUNTS, auth.account, 'get-ca', { id }) : rpc(env.ACCOUNTS, auth.account, 'list-cas');
  if (request.method === 'POST') {
    requireRecentSignIn(auth, 'create a certificate authority');
    const input = cleanCaInput(await readJson(request, 8192));
    const made = randomId('ca', 26); // 130 random bits
    const key = await makeCaKey();
    const csr = await caCsr({ publicJwk: key.publicJwk, privateKey: key.privateKey, ...input.subject });
    const sealedKey = await seal(env, { account: auth.account, gateId: made }, encoder.encode(JSON.stringify(key.privateJwk)));
    return rpc(env.ACCOUNTS, auth.account, 'create-ca', { id: made, input, public_jwk: key.publicJwk, sealed_key: sealedKey, csr: csr.pem });
  }
  if (request.method === 'PUT') {
    requireRecentSignIn(auth, 'upload a certificate authority\'s certificate');
    const body = await readJson(request, CA_CHAIN.maxPemBytes + 1024);
    const ca = await rpc(env.ACCOUNTS, auth.account, 'get-ca', { id });
    const checked = await checkCaChain({ chain: body.chain, publicJwk: ca.public_jwk });
    return rpc(env.ACCOUNTS, auth.account, 'set-ca-chain', {
      id, public_x: ca.public_jwk.x, chain: checked.certificates.map(der => pem(der)).join(''), summary: checked.summary,
      not_after: checked.not_after, issuer_name: btoa(String.fromCharCode(...checked.subject)),
      key_id: checked.key_id ? btoa(String.fromCharCode(...checked.key_id)) : null
    });
  }
  requireRecentSignIn(auth, 'delete a certificate authority');
  return rpc(env.ACCOUNTS, auth.account, 'delete-ca', { id });
}
