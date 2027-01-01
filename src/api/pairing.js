import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { PAIRING_LIMITS } from '../utils/limits.js';
import { HOUR, MINUTE, SECOND } from '../utils/time.js';
import { deriveValue, signToken, verifyToken } from '../auth/tokens.js';
import { requireRecentSignIn, recentlySignedIn } from '../auth/reverify.js';
import { appAudience } from '../services/issuer.js';
import { issueCredential, withAttestation, cleanDevice } from '../services/credentials.js';
import { readEnrollRequest } from './enrollments.js';
import { confirmation } from './readiness.js';
import { askToConfirm } from './sign-in-gates.js';
import { DASHBOARD_GRANTS } from './signup.js';

/**
 * Adding a device by letting it and a signed-in one read each other's screen (spec/pairing.md).
 * One object per code (EnrollmentDO, named by the code) holds the pairing, takes one reader and one
 * decision, and erases itself.
 */
const TICKET = 'prw_';
const POLL_INTERVAL = 2;
const seconds = ms => Math.floor(ms / 1000);

/** A code as typed or read: 8 characters, forgiving about case, dashes and look-alikes. */
function readCode(value) {
  const code = String(value ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  assert(/^[0-9A-HJKMNP-TV-Z]{8}$/.test(code), 'invalid_pair_code', 'A code has 8 letters and digits, like K7QM-2X9D');
  return code;
}
const shown = code => `${code.slice(0, 4)}-${code.slice(4)}`;
const pairing = (env, code, op, args = {}) => rpc(env.ENROLLMENTS, `pair:${code}`, op, args);

/** The network an address belongs to: an IPv4 address, or an IPv6 /64, which one home shares. */
function networkOf(request) {
  const address = request.headers.get('CF-Connecting-IP') || 'local';
  if (!address.includes(':')) return address;
  const [head, tail] = address.toLowerCase().split('::');
  const left = head ? head.split(':') : []; const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return groups.slice(0, 4).map(g => g.replace(/^0+(?=.)/, '')).join(':');
}

/** The new devices waiting on a network; its address is never the object's name. */
const nearby = async (env, network, op, args = {}) => rpc(env.ENROLLMENTS, `net:${await deriveValue(env.TOKEN_SIGNING_KEY, `pair-net:${network}`)}`, op, args);

/**
 * The new device, from its signed request; what it asks for is ignored (it becomes a dashboard
 * device), except the one account it may join (`requested_account`), if it names one.
 */
async function newDevice(jws, env) {
  const { jwk, payload, lifetime, attestation, account } = await readEnrollRequest(jws, { env, allowAccount: true, defaults: { aud: [appAudience(env)], grants: DASHBOARD_GRANTS } });
  return { jwk, lifetime, attestation, device: cleanDevice(payload.device), ...(account ? { account } : {}) };
}

/**
 * A new device that names its account pairs with no other: refused before the code is spent. Either
 * side may hear this, and the new one may know only the end of the other's account id.
 */
function requireWantedAccount(joining, account) {
  const wanted = joining?.account;
  if (!wanted || !account || wanted === account) return;
  assert(false, 'account_mismatch', `The new device is only for account ${wanted}, and the signed-in device is on another one, ending in ${accountEnding(account)}`, 409, { expected_account: wanted, account_ending: accountEnding(account) });
}

const waitTicket = (env, code, id) => signToken(TICKET, { code, id, exp: seconds(Date.now() + PAIRING_LIMITS.keepMs) }, env.TOKEN_SIGNING_KEY);
const accountEnding = account => account.slice(-4);
const twoDigits = () => 10 + crypto.getRandomValues(new Uint32Array(1))[0] % 90;
/** What to call the signed-in side on the new device's screen. */
const nameOf = auth => auth.device?.payload?.device?.name ?? null;

async function open(env, entry, link, for_ms = PAIRING_LIMITS.codeMs) {
  const code = randomId('c', 8).slice(2);
  await pairing(env, code, 'pair-open', { entry, for_ms });
  return { code: shown(code), url: `${env.APP_ORIGIN}/pair.html#${link}-${shown(code)}`, expires_in: seconds(for_ms), interval: POLL_INTERVAL };
}

/**
 * POST /api/v1/pairings { request }: the new device shows a code, and a number for a signed-in one
 * on the same network. It learns nothing about whether there is one.
 */
export async function startPairing(request, env) {
  const body = await readJson(request, 32768);
  const id = randomId('pai');
  const joining = await newDevice(body.request, env); const network = networkOf(request);
  const opened = await open(env, { kind: 'request', id, joining, network }, 'add');
  const code = readCode(opened.code);
  const { number } = await nearby(env, network, 'nearby-add', { id, code, name: joining.device.name ?? null });
  return { ...opened, nearby_number: number, ticket: await waitTicket(env, code, id) };
}

/** A code of this account, for a device to join it. */
async function offer(request, env, auth, for_ms) {
  await rpc(env.ACCOUNTS, auth.account, 'rate-limit', { id: 'pair-code', limit: PAIRING_LIMITS.codesPerHour, window_ms: HOUR });
  return open(env, { kind: 'offer', id: randomId('pai'), account: auth.account, by: nameOf(auth), network: networkOf(request) }, 'join', for_ms);
}

/** POST /api/v1/pairings/offer: a signed-in device shows a code. */
export const offerPairing = (request, env, auth) => offer(request, env, auth);

/**
 * POST /api/v1/pairings/compare { code }: a signed-in device read the code of another signed-in one
 * (spec/pairing.md §4.1). Each hears the other's name and the end of its account id, and whether the
 * accounts are one; nothing is added. Its `comparison` is what then lets this device, and no other, join.
 */
export async function comparePairing(request, env, auth) {
  const code = readCode((await readJson(request, 1024)).code);
  await limitClaims(env, auth);
  const comparison = randomId('cmp');
  const entry = await pairing(env, code, 'pair-compare', { compared: { id: comparison, account: auth.account, by: nameOf(auth) } });
  return { status: entry.status, comparison, expires_at: seconds(entry.ends_at), interval: POLL_INTERVAL, ...otherSide(entry, auth.account) };
}

/**
 * POST /api/v1/pairings/invite { code, comparison }: after comparing, ask the other device to join
 * this account instead. Answers as `offer` does; the other device gets the code from its `status`.
 */
export async function invitePairing(request, env, auth) {
  const body = await readJson(request, 1024);
  const code = readCode(body.code);
  const opened = await offer(request, env, auth, PAIRING_LIMITS.decideMs);
  await pairing(env, code, 'pair-invite', { comparison: body.comparison, account: auth.account, invite: opened.code });
  return opened;
}

/** POST /api/v1/pairings/join { code, request, comparison? }: the new device read a signed-in one's code. */
export async function joinPairing(request, env) {
  const body = await readJson(request, 32768);
  const code = readCode(body.code);
  const joining = await newDevice(body.request, env);
  requireWantedAccount(joining, (await pairing(env, code, 'pair-get'))?.account);
  const entry = await pairing(env, code, 'pair-read', { kind: 'offer', network: networkOf(request), comparison: body.comparison, patch: { joining, number: twoDigits() } });
  return { status: 'read', ticket: await waitTicket(env, code, entry.id), interval: POLL_INTERVAL, ...readBy(entry) };
}

/** Codes one account may try a minute, whatever for. */
const limitClaims = (env, auth) => rpc(env.ACCOUNTS, auth.account, 'rate-limit', { id: 'pair-claim', limit: PAIRING_LIMITS.claimsPerMinute, window_ms: MINUTE });

/** The number a new device on the same network shows, as typed. */
function readNumber(value) {
  const number = String(value).trim();
  assert(/^[1-9][0-9]{3}$/.test(number), 'invalid_request', 'nearby_number is the 4 digits the new device shows');
  return Number(number);
}

/**
 * POST /api/v1/pairings/claim { code } or { nearby_number }: a signed-in device read the new one's
 * code, or, on the same network, the number it shows.
 */
export async function claimPairing(request, env, auth) {
  const body = await readJson(request, 1024); const network = networkOf(request);
  const shownNumber = body.nearby_number === undefined ? null : readNumber(body.nearby_number);
  const typed = shownNumber === null ? readCode(body.code) : null;
  await limitClaims(env, auth);
  const code = typed ?? (await nearby(env, network, 'nearby-find', { number: shownNumber })).code;
  requireWantedAccount((await pairing(env, code, 'pair-get'))?.joining, auth.account);
  const entry = await pairing(env, code, 'pair-read', { kind: 'request', network, patch: { account: auth.account, by: nameOf(auth), number: shownNumber ?? twoDigits() } });
  await nearby(env, entry.network, 'nearby-remove', { id: entry.id });
  return approverView(env, auth, code, entry);
}

/** What the new device may know once its code was read: which device and account, and the number. */
const readBy = entry => ({ by: entry.by, account_ending: accountEnding(entry.account), number: entry.number });

/** POST /api/v1/pairings/wait { ticket }: the new device asks whether it is in yet. */
export async function waitPairing(request, env) {
  const { ticket } = await readJson(request, 4096);
  const data = await verifyToken(ticket || '', TICKET, env.TOKEN_SIGNING_KEY);
  assert(data, 'invalid_pairing', 'This pairing is over; start again', 410);
  const entry = await pairing(env, data.code, 'pair-get');
  if (!entry || entry.id !== data.id) return { status: 'expired' };
  const asked = entry.status === 'read' && entry.confirm?.until > Date.now() ? { confirm_url: entry.confirm.url } : {};
  return { status: entry.status, interval: POLL_INTERVAL, ...(entry.account ? readBy(entry) : {}), ...asked, ...(entry.status === 'approved' ? { credential: entry.credential, account: entry.account } : {}) };
}

/** What a signed-in device may know of the other one it is compared with: its name, and the end of its account id. */
const otherSide = (other, mine) => ({ by: other.by, account_ending: accountEnding(other.account), same_account: other.account === mine });

/** Why a pairing that no new device has read cannot be approved. */
const TOO_EARLY = { open: 'No device has read this code yet', compared: 'The other device has not asked to join yet' };

/** What the signed-in device sees: the new device, and whether approving needs a confirmation first. */
async function approverView(env, auth, code, entry) {
  const view = { code: shown(code), status: entry.status, expires_at: seconds(entry.ends_at), interval: POLL_INTERVAL };
  if (entry.status === 'compared') return { ...view, ...otherSide(entry.compared, auth.account), ...(entry.invite ? { invite: entry.invite } : {}) };
  if (entry.status !== 'read') return view;
  const { joining } = entry;
  const state = await confirmation(env, auth);
  return { ...view, device: withAttestation(joining.device, joining.attestation, seconds(Date.now())), number: entry.number, same_network: entry.same_network, account: auth.account, ready: !mustConfirm(auth, state), confirmation: state };
}

/** A passkey, or any other gate that can confirm this session, must have done so (spec/pairing.md §2). */
const mustConfirm = (auth, state) => !recentlySignedIn(auth) && state.gates.length > 0;

/** The pairing this session's account claimed or offered. */
async function ownPairing(env, auth, body) {
  const code = readCode(body.code);
  const entry = await pairing(env, code, 'pair-get');
  assert(entry && entry.account === auth.account, 'pairing_not_found', 'This code is over, or belongs to another account; start again', 404);
  return { code, entry };
}

/**
 * POST /api/v1/pairings/status { code }: the signed-in device follows a pairing of its account. While
 * its own code waits to be read, it also hears which new devices wait on its network.
 */
export async function pairingStatus(request, env, auth) {
  const { code, entry } = await ownPairing(env, auth, await readJson(request, 1024));
  const view = await approverView(env, auth, code, entry);
  return entry.kind === 'offer' && entry.status === 'open' ? { ...view, nearby: (await nearby(env, networkOf(request), 'nearby-list')).devices } : view;
}

/** What can be done once the new device and this one have read each other, and not before or after. */
function requireRead(entry) {
  assert(entry.status === 'read', 'already_decided', TOO_EARLY[entry.status] ?? `This pairing is already ${entry.status}`, 409);
}

/**
 * POST /api/v1/pairings/ask { code }: ask the account's gates to confirm this device, as POST
 * /api/v1/session/reverify does, and let the new device answer too (spec/pairing.md §2.1): the
 * passkey may be on that one. It gets the signed link of the approval page in its next /wait, and
 * never the number, which its owner reads on this device's screen.
 */
export async function askPairing(request, env, auth) {
  assert(auth.kind === 'device' && auth.device?.dba, 'device_only', 'Only a dashboard device confirms through gates; a browser session signs in again', 400);
  const { code, entry } = await ownPairing(env, auth, await readJson(request, 1024));
  requireRead(entry);
  const asked = await askToConfirm(env, auth);
  const { approve_url: url, entries } = asked.gate_request ?? {};
  if (url) await pairing(env, code, 'pair-ask', { account: auth.account, confirm: { url, until: Date.now() + entries[0].expires_in * SECOND } });
  return asked;
}

/** POST /api/v1/pairings/approve { code, device_name? }: put the new device on the account, free. */
export async function approvePairing(request, env, auth) {
  const body = await readJson(request, 4096);
  const { code, entry } = await ownPairing(env, auth, body);
  requireRead(entry);
  if (mustConfirm(auth, await confirmation(env, auth))) requireRecentSignIn(auth, 'add a device to this account');
  await rpc(env.ACCOUNTS, auth.account, 'rate-limit', { id: 'pair-approve', limit: PAIRING_LIMITS.devicesPerHour, window_ms: HOUR });
  const { joining } = entry;
  const issued = await issueCredential(env, auth.account, {
    public_jwk: joining.jwk, device: { ...joining.device, ...(body.device_name ? { name: body.device_name } : {}) },
    aud: [appAudience(env)], grants: DASHBOARD_GRANTS, lifetime_seconds: joining.lifetime
  }, { source: 'pairing', chargeId: `pair-${entry.id}`, attestation: joining.attestation, free: true });
  await pairing(env, code, 'pair-decide', { account: auth.account, result: { status: 'approved', credential: issued.credential } });
  return { status: 'approved', cid: issued.cid, device_id: issued.device_id };
}

/** POST /api/v1/pairings/deny { code }: refuse the device, or withdraw a code nobody read. */
export async function denyPairing(request, env, auth) {
  const { code } = await ownPairing(env, auth, await readJson(request, 1024));
  await pairing(env, code, 'pair-decide', { account: auth.account, result: { status: 'denied' } });
  return { status: 'denied' };
}
