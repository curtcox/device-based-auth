import { ApiError, assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { signToken, verifyToken } from '../auth/tokens.js';
import { DEVICE, PUBLIC } from '../auth/scopes.js';
import { price } from '../utils/pricing.js';
import { LOCATION_HANDOFF_LIMITS } from '../utils/limits.js';

/**
 * Location sample handoffs (todo/owner_requests.md, ^location-sample-handoff): a phone, which has
 * no CLI, sends its location samples to the CLI that asked, sealed to a key only that CLI holds.
 * `dba location receive` opens a slot and shows a link to the phone page whose fragment holds the
 * slot's upload token and the CLI's public key, neither of which reaches this service from the
 * page's address. The page seals and uploads once, with no sign-in; the CLI fetches and opens it.
 * DBA keeps only the ciphertext, until it is fetched or after a day.
 */
const V1 = '/api/v1';
const handler = 'location-handoffs';
/** Upload tokens: they let anyone holding the link send one upload to one slot, so they are not secret-scanned. */
const UPLOAD_PREFIX = 'lhot_';
const PAGE = '/tools/location.html';
const JWE = /^[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const ID = /^lho_[A-Za-z0-9]{16}$/;

export const LOCATION_HANDOFF_ROUTES = [
  { method: 'POST', path: `${V1}/location-handoffs`, access: DEVICE, handler, billable: 'location_handoff', bodyOptional: true, summary: 'Open a slot for a phone\'s location samples, for a day: { id, link, expires_at, max_bytes }. Add "~" and the base64url x and y of a fresh P-256 public key to link\'s fragment and open it on the phone, whose page seals its samples to that key and sends them once. `dba location receive` does all of it. At most 3 wait at once for one device.' },
  { method: 'GET', path: `${V1}/location-handoffs/:id`, access: DEVICE, handler, noStore: true, summary: 'What the phone sent to a slot this device opened: { status: "waiting", expires_at }, or { status: "received", sealed, sent_at } once, then the slot is deleted. sealed is a compact JWE (ECDH-ES, A256GCM) of the samples as JSON lines. Free; poll every few seconds.' },
  { method: 'POST', path: `${V1}/location-handoffs/upload`, access: PUBLIC, handler: 'location-handoff-upload', free: true, summary: 'Send sealed samples to a slot, once: { token, sealed }, with token from the link\'s fragment and sealed a compact JWE of at most 1 MiB. Needs no sign-in: the token is the permission. Answers { id, sent_at, bytes }.' }
];

/** Who opened the slot: this credential and its device, as change requests name an asker. */
const requesterOf = auth => ({ cid: auth.device.payload.cid, device_id: auth.device.payload.sub });

async function open(env, auth) {
  const id = randomId('lho', 16);
  const expiresAt = Date.now() + LOCATION_HANDOFF_LIMITS.lifetimeMs;
  const opened = await rpc(env.ACCOUNTS, auth.account, 'location-handoff-open', { id, requester: requesterOf(auth), expires_at: expiresAt, amount: price('location_handoff') });
  const token = await signToken(UPLOAD_PREFIX, { a: auth.account, i: id, exp: Math.ceil(expiresAt / 1000) }, env.TOKEN_SIGNING_KEY);
  return { id, link: `${env.APP_ORIGIN}${PAGE}#receive=${token}`, expires_at: expiresAt, max_bytes: LOCATION_HANDOFF_LIMITS.bytes, cost_microdollars: opened.charged, balance_microdollars: opened.balance_microdollars };
}

/** POST and GET /api/v1/location-handoffs[/:id], for the device that opens and empties slots. */
export async function locationHandoffs(route, request, env, auth) {
  if (request.method === 'POST') return open(env, auth);
  assert(ID.test(route.params.id ?? ''), 'not_found', 'Handoff not found, or it expired', 404);
  return rpc(env.ACCOUNTS, auth.account, 'location-handoff-take', { id: route.params.id, requester: requesterOf(auth) });
}

/** POST /api/v1/location-handoffs/upload: the phone's one upload. */
export async function locationHandoffUpload(request, env) {
  const { token, sealed } = await readJson(request, LOCATION_HANDOFF_LIMITS.bytes + 4096);
  const slot = await verifyToken(token, UPLOAD_PREFIX, env.TOKEN_SIGNING_KEY, 512);
  if (!slot || !ID.test(slot.i ?? '') || typeof slot.a !== 'string') throw new ApiError(410, 'handoff_expired', 'This link has expired or is not one dba location receive made: ask the CLI for a new one');
  assert(typeof sealed === 'string' && JWE.test(sealed), 'invalid_sealed', 'sealed must be a compact JWE sealed to the key in the link');
  assert(sealed.length <= LOCATION_HANDOFF_LIMITS.bytes, 'too_large', `At most ${LOCATION_HANDOFF_LIMITS.bytes / 1024 / 1024} MiB of sealed samples: download the file on the phone instead`, 413);
  return rpc(env.ACCOUNTS, slot.a, 'location-handoff-put', { id: slot.i, sealed });
}
