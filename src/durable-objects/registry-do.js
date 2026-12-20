import { assert, errorResponse } from '../utils/errors.js';
import { b64u, unb64u } from '../../packages/verify/src/jose.js';
import { LEDGER_AUDIENCE, PROVIDER_AUDIENCES, firstParty } from '../services/first-party.js';

export const AUDIENCE_NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$|^localhost(?::\d{1,5})?$|^[a-z0-9-]+\.localhost(?::\d{1,5})?$/;
export const NAMESPACE = /^[a-z0-9-]{1,32}$/;
// Bump when FIRST_PARTY or PROVIDER_AUDIENCES gains an audience or action (v3: dba:networks:read/write; v4:
// subetha:notify, task S16; v5: joined accounts, task B11; v6: dba:links:* and dba:workload:*, B17;
// v7: dba:identity:read/write, B17 VX7; v12: VX3 provider audiences github.com, graph.microsoft.com, googleapis.com; v13: github:gists:read; v14: google:photos:read; v15: google:chat:read, google:meet:read; v16: ms:copilot:connections, ms:copilot:items; v17: hashbin:circle:manage, hashbin:circle:read/check, B19; v18: subetha:topics:setup; v19: tally, the ledger; v20: tally joined-view summary and service read; v22: dba:certificates:read/write, B6; v24: hashbin:aliases:share).
const SEED_VERSION = 'seeded:v26';
/** Digest of every first-party and provider audience action seeded at SEED_VERSION; a test fails when catalogs change without a bump. */
export const SEEDED_ACTIONS_DIGEST = '87f4c55f789e';
const RESERVED = new Set(['dba', 'hashbin', 'cronly', 'subetha', 'tally', 'admin', 'system', 'test', 'example']);

/**
 * The global registry of audiences (relying parties): name (a domain), action namespace,
 * owner account, action catalog and OpenID Connect redirect URIs. Small and read-mostly.
 */
/** Index an audience's MCP URL; one audience per URL. */
async function claimMcpUrl(tx, url, name) {
  const holder = await tx.get(`mcp:${url}`);
  assert(!holder || holder === name, 'mcp_url_taken', 'Another audience already names that MCP URL', 409);
  await tx.put(`mcp:${url}`, name);
}

/** A device's pairwise subject at one site: `pds_` + HMAC-SHA-256 of its key id under the site's key. */
async function deviceSubject(key, dk) {
  const hmac = await crypto.subtle.importKey('raw', unb64u(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `pds_${b64u(new Uint8Array(await crypto.subtle.sign('HMAC', hmac, new TextEncoder().encode(dk))))}`;
}

export class RegistryDO {
  constructor(ctx, env) { this.storage = ctx.storage; this.env = env; }

  /**
   * Adds the first-party audiences. A registry seeded before an audience joined FIRST_PARTY gets
   * it on the next version, unless its name or namespace was taken meanwhile: a customer's
   * audience is never overwritten (the owner then resolves it by hand). Existing operator-owned
   * first-party catalogs gain new actions without changing their policies or other settings.
   */
  async seed(tx) {
    // Only this instance's first-party sites (FIRST_PARTY_SITES); naming another site later seeds
    // it on the next request, as a version bump would. A site taken out stays registered.
    const sites = firstParty(this.env);
    const marker = this.env?.FIRST_PARTY_SITES === undefined || this.env?.FIRST_PARTY_SITES === null ? SEED_VERSION : `${SEED_VERSION}:${sites.map(s => s.name).join(',')}`;
    if (await tx.get(marker)) return;
    for (const audience of [...sites, LEDGER_AUDIENCE, ...PROVIDER_AUDIENCES]) {
      const current = await tx.get(`aud:${audience.name}`);
      const namespaceOwner = await tx.get(`ns:${audience.namespace}`);
      if (current) {
        if (current.first_party && current.owner === (this.env.OPERATOR_ACCOUNT || 'operator') && current.namespace === audience.namespace && namespaceOwner === audience.name) {
          const actions = new Set(current.catalog.map(entry => entry.action));
          const added = audience.catalog.filter(entry => !actions.has(entry.action));
          const serviceActions = new Set(audience.catalog.filter(entry => entry.service).map(entry => entry.action));
          const catalog = current.catalog.map(entry => serviceActions.has(entry.action) ? { ...entry, service: true } : entry);
          await tx.put(`aud:${audience.name}`, { ...current, summary_url: audience.summary_url, catalog: [...catalog, ...added] });
        }
        continue;
      }
      if (namespaceOwner) continue;
      await tx.put(`aud:${audience.name}`, { ...audience, owner: this.env.OPERATOR_ACCOUNT || 'operator', first_party: true, verified: true, accept_access_tokens: true, created_at: 0 });
      await tx.put(`ns:${audience.namespace}`, audience.name);
    }
    await tx.put(marker, true);
  }

  async fetch(request) {
    try {
      const args = await request.json(); const now = args.now ?? Date.now();
      return Response.json(await this.storage.transaction(async tx => {
        await this.seed(tx);
        switch (args.op) {
          case 'get': { const a = await tx.get(`aud:${args.name}`); assert(a, 'unknown_audience', `Unknown audience ${args.name}`, 404); return a; }
          case 'get-many': {
            const found = {};
            for (const name of args.names) { const a = await tx.get(`aud:${name}`); assert(a, 'unknown_audience', `Unknown audience ${name}`, 400); found[name] = a; }
            return found;
          }
          case 'webhooks': {
            // Revocation webhook URLs for the named audiences that have one (unknown names skipped).
            const hooks = {};
            for (const name of args.names.slice(0, 100)) { const a = await tx.get(`aud:${name}`); if (a?.revocation_webhook) hooks[name] = a.revocation_webhook; }
            return hooks;
          }
          case 'account-event-webhooks': {
            // Webhooks of the named audiences that `owner` owns and that take its account changes.
            const hooks = {};
            for (const name of args.names) { const a = await tx.get(`aud:${name}`); if (args.owner && a?.owner === args.owner && a.account_events && a.revocation_webhook) hooks[name] = a.revocation_webhook; }
            return hooks;
          }
          // The registered audience whose connector names this MCP URL, if any.
          case 'connector-site': {
            const name = await tx.get(`mcp:${args.url}`);
            const audience = name ? await tx.get(`aud:${name}`) : null;
            return { audience: audience?.connector?.mcp_url === args.url ? audience : null };
          }
          // A device signing in to a site that signs devices in (spec/device-sign-in.md): the record
          // and the device's id there, an HMAC under a key only this record has, so it differs per
          // site, survives every other key's rotation, and is the same from every issuing account.
          case 'device-sign-in': {
            const audience = await tx.get(`aud:${args.name}`);
            assert(audience, 'unknown_audience', `Unknown audience ${args.name}`, 404);
            if (audience.sign_in_subject !== 'device') return { audience, sub: null };
            let key = await tx.get(`subkey:${args.name}`);
            if (!key) { key = b64u(crypto.getRandomValues(new Uint8Array(32))); await tx.put(`subkey:${args.name}`, key); }
            return { audience, sub: await deviceSubject(key, args.dk) };
          }
          case 'list': {
            const all = [...(await tx.list({ prefix: 'aud:' })).values()];
            return { items: args.owner ? all.filter(a => a.owner === args.owner) : all.map(({ name, namespace, description, first_party }) => ({ name, namespace, description, first_party: !!first_party })) };
          }
          case 'register': {
            const { name, namespace } = args.audience;
            assert(AUDIENCE_NAME.test(name), 'invalid_audience', 'Audience name must be a lower-case domain name');
            assert(NAMESPACE.test(namespace) && !RESERVED.has(namespace), 'invalid_namespace', 'Namespace must be 1–32 of a-z, 0-9 and "-", and not reserved');
            assert(!(await tx.get(`aud:${name}`)), 'audience_exists', 'That audience is already registered', 409);
            assert(!(await tx.get(`ns:${namespace}`)), 'namespace_taken', 'That namespace is already taken', 409);
            const record = { ...args.audience, owner: args.owner, created_at: now };
            if (record.connector) await claimMcpUrl(tx, record.connector.mcp_url, name);
            await tx.put(`aud:${name}`, record); await tx.put(`ns:${namespace}`, name);
            return record;
          }
          case 'update': {
            const current = await tx.get(`aud:${args.name}`);
            assert(current, 'unknown_audience', 'Unknown audience', 404);
            assert(current.owner === args.owner, 'forbidden', 'You do not own this audience', 403);
            const next = { ...current, ...args.changes, name: current.name, namespace: current.namespace, owner: current.owner, updated_at: now };
            if (next.connector === null) delete next.connector;
            // The MCP URL index follows the audience's connector (^thirdparty-connectors).
            if (current.connector?.mcp_url !== next.connector?.mcp_url) {
              if (next.connector) await claimMcpUrl(tx, next.connector.mcp_url, current.name);
              if (current.connector && (await tx.get(`mcp:${current.connector.mcp_url}`)) === current.name) await tx.delete(`mcp:${current.connector.mcp_url}`);
            }
            await tx.put(`aud:${args.name}`, next);
            return next;
          }
          // Audience address lists (done/network_constraints.md §4): the audience's owner adds or
          // removes { id, name } entries, shown on the public audience record (at most 50).
          case 'audience-address-list': {
            const current = await tx.get(`aud:${args.name}`);
            assert(current, 'unknown_audience', 'Unknown audience', 404);
            assert(current.owner === args.owner, 'not_audience_owner', 'Only the account that owns this audience can publish address lists for it', 403);
            const lists = (current.address_lists || []).filter(l => l.id !== (args.add?.id ?? args.remove));
            if (args.add) lists.push({ id: args.add.id, name: args.add.name, uri: args.add.uri });
            await tx.put(`aud:${args.name}`, { ...current, address_lists: lists.slice(-50) });
            return { address_lists: lists };
          }
          // Verified email addresses (by SHA-256 of the lower-cased address) to the one account that
          // may be recovered by email there (done/clerk_free_accounts.md §3.5).
          case 'email-get': return { account: (await tx.get(`email:${args.hash}`)) ?? null };
          case 'email-claim': {
            const holder = await tx.get(`email:${args.hash}`);
            assert(!holder || holder === args.account, 'email_in_use', 'Another account already uses this address for recovery', 409);
            if (!holder) await tx.put(`email:${args.hash}`, args.account);
            return { ok: true };
          }
          case 'email-release': {
            if ((await tx.get(`email:${args.hash}`)) === args.account) await tx.delete(`email:${args.hash}`);
            return { ok: true };
          }
          // Workload trust policy ids to the account that owns them (task B17 VX5), so the public
          // exchange finds a policy from its id alone.
          case 'trust-policy-index': {
            assert(!(await tx.get(`wtp:${args.id}`)), 'policy_exists', 'Trust policy id already in use', 409);
            await tx.put(`wtp:${args.id}`, args.account);
            return { ok: true };
          }
          case 'trust-policy-account': {
            const account = await tx.get(`wtp:${args.id}`);
            assert(account, 'unknown_policy', 'No such trust policy', 404);
            return { account };
          }
          case 'trust-policy-unindex': {
            if ((await tx.get(`wtp:${args.id}`)) === args.account) await tx.delete(`wtp:${args.id}`);
            return { ok: true };
          }
          // Linked vendor identities to their one account (task B17 VX7).
          case 'identity-claim': {
            const holder = await tx.get(`idn:${args.key}`);
            assert(!holder || holder === args.account, 'identity_linked_elsewhere', 'This vendor account is linked to another devicebasedauth.org account; unlink it there first', 409);
            if (!holder) await tx.put(`idn:${args.key}`, args.account);
            return { created: !holder };
          }
          case 'identity-account': return { account: (await tx.get(`idn:${args.key}`)) ?? null };
          // EMA assertion issuers to their one account (task B17 VX6, AN10).
          case 'assertion-issuer-claim': {
            const holder = await tx.get(`asi:${args.issuer}`);
            assert(!holder || holder === args.account, 'issuer_registered_elsewhere', 'Another devicebasedauth.org account already trusts this issuer', 409);
            if (!holder) await tx.put(`asi:${args.issuer}`, args.account);
            return { created: !holder };
          }
          case 'assertion-issuer-account': return { account: (await tx.get(`asi:${args.issuer}`)) ?? null };
          case 'assertion-issuer-release': {
            if ((await tx.get(`asi:${args.issuer}`)) === args.account) await tx.delete(`asi:${args.issuer}`);
            return { ok: true };
          }
          // Identity → the rosters (RosterDO names) holding a fact about it, to seed a later link.
          case 'identity-roster-add': {
            const rosters = (await tx.get(`idr:${args.key}`)) ?? [];
            if (!rosters.includes(args.roster) && rosters.length < 200) await tx.put(`idr:${args.key}`, [...rosters, args.roster]);
            return { ok: true };
          }
          case 'identity-roster-remove': {
            const rosters = ((await tx.get(`idr:${args.key}`)) ?? []).filter(r => r !== args.roster);
            if (rosters.length) await tx.put(`idr:${args.key}`, rosters); else await tx.delete(`idr:${args.key}`);
            return { ok: true };
          }
          case 'identity-accounts': {
            // Many identities at once (a group gate's eligible approvers): { accounts: { key: account } }.
            assert(Array.isArray(args.keys) && args.keys.length <= 1000, 'invalid_request', 'keys must list at most 1000 identities', 500);
            const accounts = {};
            for (const key of args.keys) { const account = await tx.get(`idn:${key}`); if (account) accounts[key] = account; }
            return { accounts };
          }
          case 'identity-rosters': return { rosters: (await tx.get(`idr:${args.key}`)) ?? [] };
          case 'identity-release': {
            if ((await tx.get(`idn:${args.key}`)) === args.account) await tx.delete(`idn:${args.key}`);
            return { ok: true };
          }
          default: assert(false, 'unknown_operation', 'Unknown registry operation', 500);
        }
      }));
    } catch (error) { return errorResponse(error); }
  }
}
