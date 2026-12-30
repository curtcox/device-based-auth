import { assert, errorResponse } from '../utils/errors.js';
import { AUDIENCE_OPERATIONS } from './registry/audiences.js';
import { HOLDER_OPERATIONS } from './registry/holders.js';
import { TAKEOVER_OPERATIONS } from './registry/takeovers.js';
import { DELEGATE_OPERATIONS } from './registry/delegates.js';
import { LEDGER_AUDIENCE, PROVIDER_AUDIENCES, firstParty } from '../services/first-party.js';

// Bump when FIRST_PARTY or PROVIDER_AUDIENCES gains an audience or action (v3: dba:networks:read/write; v4:
// subetha:notify, task S16; v5: joined accounts, task B11; v6: dba:links:* and dba:workload:*, B17;
// v7: dba:identity:read/write, B17 VX7; v12: VX3 provider audiences github.com, graph.microsoft.com, googleapis.com; v13: github:gists:read; v14: google:photos:read; v15: google:chat:read, google:meet:read; v16: ms:copilot:connections, ms:copilot:items; v17: hashbin:circle:manage, hashbin:circle:read/check, B19; v18: subetha:topics:setup; v19: tally, the ledger; v20: tally joined-view summary and service read; v22: dba:certificates:read/write, B6; v24: hashbin:aliases:share; v27: cronly:account; v29: subetha:routing:read/write; v30: subetha:tokens:write; v31: subetha:account:link; v32: subetha:reports:setup; v33: hashbin:availability:read, hashbin:apps:read; v34: hashbin:apps:register).
// v35: subetha:workspaces:setup and subetha:workspaces:channels:write; v36: hashbin:account (gated).
const SEED_VERSION = 'seeded:v36';
/** Digest of every first-party and provider audience action seeded at SEED_VERSION; a test fails when catalogs change without a bump. */
export const SEEDED_ACTIONS_DIGEST = '403df13a59bc';

const OPERATIONS = { ...AUDIENCE_OPERATIONS, ...HOLDER_OPERATIONS, ...TAKEOVER_OPERATIONS, ...DELEGATE_OPERATIONS };

/**
 * The global registry of audiences (relying parties): name (a domain), action namespace, owner
 * account, action catalog and OpenID Connect redirect URIs; and the indexes of what only one
 * account may hold. Small and read-mostly. The operations are in registry/, by area.
 */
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
      const { op, ...args } = await request.json();
      const now = args.now ?? Date.now();
      return Response.json(await this.storage.transaction(async tx => {
        await this.seed(tx);
        assert(Object.hasOwn(OPERATIONS, op), 'unknown_operation', 'Unknown registry operation', 500);
        return OPERATIONS[op](tx, args, now);
      }));
    } catch (error) { return errorResponse(error); }
  }
}
