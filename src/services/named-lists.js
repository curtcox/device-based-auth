import { assert } from '../utils/errors.js';
import { signJws, decodeJws } from '../../packages/verify/src/jose.js';
import { AREA_LIST_ID, HOURS_LIST_ID, AREA_LIST_TYP, HOURS_LIST_TYP, areaListErrors, hoursListErrors, grantNamedLists } from '../../packages/verify/src/named-lists.js';
import { ROLE_ID, ROLE_TYP, roleErrors, grantRoles } from '../../packages/verify/src/roles.js';
import { activeSigner, issuerName } from './issuer.js';
import { ADDRESS_LIST_LIFETIME_S } from './address-lists.js';
import { MINUTE } from '../utils/time.js';

/**
 * Named area and hours lists (done/named_area_lists.md, spec/lists.md §2): account-owned places
 * and opening hours that grants name in where.lists and when.lists. Each is published as a signed
 * document beside the address lists, re-signed and priced the same way.
 */
export const NAMED_LIST_KINDS = Object.freeze({
  area: { kind: 'area', prefix: 'arl', path: 'areas', typ: AREA_LIST_TYP, id: AREA_LIST_ID, fields: ['areas'], errors: areaListErrors, label: 'area list' },
  hours: { kind: 'hours', prefix: 'hrl', path: 'hours', typ: HOURS_LIST_TYP, id: HOURS_LIST_ID, fields: ['tz', 'windows'], errors: hoursListErrors, label: 'hours list' },
  // Roles (spec/roles.md): named sets of devices. `empty` is what a deleted one publishes.
  role: { kind: 'role', prefix: 'role', path: 'roles', typ: ROLE_TYP, id: ROLE_ID, fields: ['max_members', 'members'], errors: roleErrors, label: 'role' }
});
export const NAMED_LIST_LIMITS = Object.freeze({ perAccount: 50, nameLength: 100, unitBytes: 16384, bodyBytes: 160 * 1024 });

/** The kind of a list id (`arl_…` or `hrl_…`), or null. */
export function namedListKind(id) {
  if (typeof id !== 'string') return null;
  return Object.values(NAMED_LIST_KINDS).find(k => k.id.test(id)) || null;
}

/** Where a list is published: status.devicebasedauth.org/v1/areas/{id} or /v1/hours/{id}. */
export function namedListUri(env, id) { return `${env.STATUS_ORIGIN || 'https://status.devicebasedauth.org'}/${namedListKey(id)}`; }

/** The R2 key of a published list. */
export function namedListKey(id) { return `v1/${namedListKind(id).path}/${id}`; }

/**
 * Check a create or replace body: { name?, areas } or { name?, tz, windows }, against the same
 * rules verifiers apply to the published copy (so a list DBA publishes is never unavailable).
 * @returns {{ name?: string, body: object }}
 */
export function cleanNamedListInput(kind, body, { create }) {
  const k = NAMED_LIST_KINDS[kind];
  const code = kind === 'role' ? 'invalid_role' : `invalid_${kind}_list`;
  assert(body && typeof body === 'object' && !Array.isArray(body), code, `Send { name, ${k.fields.join(', ')} }`);
  for (const key of Object.keys(body)) assert(['name', ...k.fields].includes(key), code, `Unknown field ${key}`);
  const out = {};
  if (body.name !== undefined || create) {
    assert(typeof body.name === 'string' && body.name.trim().length >= 1 && body.name.length <= NAMED_LIST_LIMITS.nameLength && ![...body.name].some(c => c.charCodeAt(0) < 32), code, `name must be 1–${NAMED_LIST_LIMITS.nameLength} characters`);
    out.name = body.name.trim();
  }
  if (kind === 'role') body = { max_members: body.max_members ?? 1, members: body.members ?? [] };
  const errors = k.errors(body);
  assert(errors.length === 0, code, errors.slice(0, 5).join('; '));
  out.body = Object.fromEntries(k.fields.map(f => [f, body[f]]));
  return out;
}

/** How many priced units a body is: one `address_list` unit per started 16 KiB (at least one). */
export function namedListUnits(body) {
  return Math.max(1, Math.ceil(new TextEncoder().encode(JSON.stringify(body)).length / NAMED_LIST_LIMITS.unitBytes));
}

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * True when `next` only removes entries from `prev` (areas or windows), keeping an hours list's
 * zone: a narrowing that needs no recent sign-in. Anything else may widen a grant.
 */
export function isNarrowingChange(kind, prev, next) {
  const field = { area: 'areas', hours: 'windows', role: 'members' }[kind];
  if (kind === 'role' && next.max_members > prev.max_members) return false;
  if (kind === 'hours' && prev.tz !== next.tz) return false;
  const left = [...prev[field]];
  return next[field].every(entry => {
    const i = left.findIndex(e => sameJson(e, entry));
    if (i < 0) return false;
    left.splice(i, 1);
    return true;
  });
}

/** Sign the list as it stands and put it on R2; a deleted list becomes a tombstone that matches nothing. */
export async function publishNamedList(env, { id, ver, body, deleted }, now) {
  const k = namedListKind(id);
  const signer = await activeSigner(env);
  const iat = Math.floor(now / 1000);
  const empty = { area: { areas: [] }, hours: { windows: [] }, role: { members: [] } }[k.kind];
  const payload = { iss: issuerName(env), sub: namedListUri(env, id), id, ver, iat, exp: iat + ADDRESS_LIST_LIFETIME_S, ...(deleted ? { deleted: true, ...empty } : body) };
  const jwt = await signJws({ typ: k.typ, kid: signer.kid }, payload, signer.key);
  await env.STATUS_BUCKET.put(namedListKey(id), jwt, { httpMetadata: { contentType: 'application/jwt', cacheControl: 'public, max-age=60' } });
  return jwt;
}

/**
 * The published copy as devicebasedauth.org reads it for online decisions: straight from R2,
 * which only this Worker writes. The body, or null when missing, deleted or expired.
 */
export async function readNamedList(env, id, now = Date.now()) {
  const k = namedListKind(id);
  if (!k) return null;
  const object = await env.STATUS_BUCKET.get(namedListKey(id));
  if (!object) return null;
  let payload;
  try { ({ payload } = decodeJws((await object.text()).trim(), 4 * 1024 * 1024)); } catch { return null; }
  if (payload.deleted || !(payload.exp * 1000 > now) || k.errors(payload).length) return null;
  return { ...Object.fromEntries(k.fields.map(f => [f, payload[f]])), ver: payload.ver };
}

// Per environment: id -> { list, until }. A list is read from R2 at most once a minute per isolate.
const onlineCaches = new WeakMap();

/**
 * The area_lists and hours_lists context for online decisions: each live list a grant names at
 * its canonical URI; others are left out, so they count as unavailable.
 */
export async function resolveNamedLists(env, payload, now = Date.now()) {
  let cache = onlineCaches.get(env);
  if (!cache) { cache = new Map(); onlineCaches.set(env, cache); }
  const out = {};
  for (const kind of ['area', 'hours', 'role']) {
    const lists = {};
    for (const { id, uri } of kind === 'role' ? grantRoles(payload) : grantNamedLists(payload.grants, kind).slice(0, 8)) {
      if (!namedListKind(id) || uri !== namedListUri(env, id)) continue;
      let hit = cache.get(id);
      if (!hit || hit.until <= now) {
        hit = { list: await readNamedList(env, id, now), until: now + MINUTE };
        if (cache.size >= 1000) cache.delete(cache.keys().next().value);
        cache.set(id, hit);
      }
      if (hit.list) lists[id] = hit.list;
    }
    if (Object.keys(lists).length) out[kind === 'role' ? 'roles' : `${kind}_lists`] = lists;
  }
  return out;
}

/** Issuance: every named list a grant names must be at its canonical URI. */
export function checkGrantNamedListUris(env, grants) {
  for (const [i, grant] of grants.entries()) {
    for (const l of [...(grant?.where?.lists || []), ...(grant?.when?.lists || [])]) {
      assert(namedListKind(l.id) && l.uri === namedListUri(env, l.id), 'invalid_grants', `grants[${i}]: list ${l.id} must be named with its URI ${namedListKind(l.id) ? namedListUri(env, l.id) : ''}`.trim());
    }
  }
}
