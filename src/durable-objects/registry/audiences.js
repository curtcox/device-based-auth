/**
 * RegistryDO's audience operations: the relying parties themselves, their webhooks, connector MCP
 * URLs, address lists and device subjects. Each is `(tx, args, now) => result`.
 */
import { assert } from '../../utils/errors.js';
import { b64u, unb64u } from '../../../packages/verify/src/jose.js';

export const AUDIENCE_NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$|^localhost(?::\d{1,5})?$|^[a-z0-9-]+\.localhost(?::\d{1,5})?$/;
const NAMESPACE = /^[a-z0-9-]{1,32}$/;
const RESERVED = new Set(['dba', 'hashbin', 'cronly', 'subetha', 'tally', 'admin', 'system', 'test', 'example']);
const MAX_ADDRESS_LISTS = 50;

/** Index an audience's MCP URL; one audience per URL. */
async function claimMcpUrl(tx, url, name) {
  const holder = await tx.get(`mcp:${url}`);
  assert(!holder || holder === name, 'mcp_url_taken', 'Another audience already names that MCP URL', 409);
  await tx.put(`mcp:${url}`, name);
}

/** Move the MCP URL index with an audience's connector (^thirdparty-connectors). */
async function moveMcpUrl(tx, name, from, to) {
  if (from === to) return;
  if (to) await claimMcpUrl(tx, to, name);
  if (from && (await tx.get(`mcp:${from}`)) === name) await tx.delete(`mcp:${from}`);
}

/** A device's pairwise subject at one site: `pds_` + HMAC-SHA-256 of its key id under the site's key. */
async function deviceSubject(key, dk) {
  const hmac = await crypto.subtle.importKey('raw', unb64u(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `pds_${b64u(new Uint8Array(await crypto.subtle.sign('HMAC', hmac, new TextEncoder().encode(dk))))}`;
}

async function known(tx, name, status = 404) {
  const audience = await tx.get(`aud:${name}`);
  assert(audience, 'unknown_audience', `Unknown audience ${name}`, status);
  return audience;
}

/** Revocation webhook URLs, by name, of the named audiences that have one and pass `takes`. */
async function webhooksOf(tx, names, takes) {
  const hooks = {};
  for (const name of names) {
    const audience = await tx.get(`aud:${name}`);
    if (audience?.revocation_webhook && takes(audience)) hooks[name] = audience.revocation_webhook;
  }
  return hooks;
}

const listed = ({ name, namespace, description, first_party }) => ({ name, namespace, description, first_party: !!first_party });

export const AUDIENCE_OPERATIONS = {
  get: (tx, { name }) => known(tx, name),

  async 'get-many'(tx, { names }) {
    const found = {};
    for (const name of names) found[name] = await known(tx, name, 400);
    return found;
  },

  /** Revocation webhook URLs for the named audiences that have one (unknown names skipped). */
  webhooks: (tx, { names }) => webhooksOf(tx, names.slice(0, 100), () => true),

  /** Webhooks of the named audiences that `owner` owns and that take its account changes. */
  'account-event-webhooks': (tx, { names, owner }) => webhooksOf(tx, names, a => Boolean(owner && a.owner === owner && a.account_events)),

  /** The registered audience whose connector names this MCP URL, if any. */
  async 'connector-site'(tx, { url }) {
    const name = await tx.get(`mcp:${url}`);
    const audience = name ? await tx.get(`aud:${name}`) : null;
    return { audience: audience?.connector?.mcp_url === url ? audience : null };
  },

  /**
   * A device signing in to a site that signs devices in (spec/device-sign-in.md): the record and
   * the device's id there, an HMAC under a key only this record has, so it differs per site,
   * survives every other key's rotation, and is the same from every issuing account.
   */
  async 'device-sign-in'(tx, { name, dk }) {
    const audience = await known(tx, name);
    if (audience.sign_in_subject !== 'device') return { audience, sub: null };
    let key = await tx.get(`subkey:${name}`);
    if (!key) { key = b64u(crypto.getRandomValues(new Uint8Array(32))); await tx.put(`subkey:${name}`, key); }
    return { audience, sub: await deviceSubject(key, dk) };
  },

  async list(tx, { owner }) {
    const all = [...(await tx.list({ prefix: 'aud:' })).values()];
    return { items: owner ? all.filter(a => a.owner === owner) : all.map(listed) };
  },

  async register(tx, { audience, owner }, now) {
    const { name, namespace } = audience;
    assert(AUDIENCE_NAME.test(name), 'invalid_audience', 'Audience name must be a lower-case domain name');
    assert(NAMESPACE.test(namespace) && !RESERVED.has(namespace), 'invalid_namespace', 'Namespace must be 1–32 of a-z, 0-9 and "-", and not reserved');
    assert(!(await tx.get(`aud:${name}`)), 'audience_exists', 'That audience is already registered', 409);
    assert(!(await tx.get(`ns:${namespace}`)), 'namespace_taken', 'That namespace is already taken', 409);
    const record = { ...audience, owner, created_at: now };
    if (record.connector) await claimMcpUrl(tx, record.connector.mcp_url, name);
    await tx.put(`aud:${name}`, record);
    await tx.put(`ns:${namespace}`, name);
    return record;
  },

  async update(tx, { name, owner, changes }, now) {
    const current = await known(tx, name);
    assert(current.owner === owner, 'forbidden', 'You do not own this audience', 403);
    const next = { ...current, ...changes, name: current.name, namespace: current.namespace, owner: current.owner, updated_at: now };
    if (next.connector === null) delete next.connector;
    await moveMcpUrl(tx, current.name, current.connector?.mcp_url, next.connector?.mcp_url);
    await tx.put(`aud:${name}`, next);
    return next;
  },

  /**
   * Audience address lists (done/network_constraints.md §4): the audience's owner adds or removes
   * { id, name } entries, shown on the public audience record.
   */
  async 'audience-address-list'(tx, { name, owner, add, remove }) {
    const current = await known(tx, name);
    assert(current.owner === owner, 'not_audience_owner', 'Only the account that owns this audience can publish address lists for it', 403);
    const lists = (current.address_lists || []).filter(l => l.id !== (add?.id ?? remove));
    if (add) lists.push({ id: add.id, name: add.name, uri: add.uri });
    await tx.put(`aud:${name}`, { ...current, address_lists: lists.slice(-MAX_ADDRESS_LISTS) });
    return { address_lists: lists };
  }
};
