/**
 * Microsoft Entra as a workload issuer (task B15 MS10, todo/microsoft_integration.md §13.1):
 * an Entra app-only access token issued for DBA's operator app API (`api://devicebasedauth.org`,
 * or `ENTRA_WORKLOAD_AUDIENCE`) to an Azure managed identity, service principal or Agent 365
 * agent identity holding the assigned app role (`Workload.Exchange` by default). Matched strictly
 * by immutable tenant id (`tid`), object id (`oid`), optional application id (`azp`/`appid`) and
 * app role; delegated user tokens (`scp`) are always refused.
 */
import { assert } from '../../utils/errors.js';
import { flagEnabled } from '../registry.js';

const DEFAULT_ENTRA_AUDIENCE = 'api://devicebasedauth.org';
const DEFAULT_ENTRA_ROLE = 'Workload.Exchange';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ROLE = /^[A-Za-z0-9._-]{1,100}$/;
const KINDS = ['managed_identity', 'service_principal', 'agent_identity'];
const XMS_ACT_FCT = /^[0-9A-Za-z._ -]{1,100}$/;
const ALLOWED_KEYS = new Set(['tenant_id', 'object_id', 'azp', 'role', 'kind', 'xms_act_fct']);

export default {
  kind: 'entra',

  cleanMatch(body) {
    const m = body.match ?? {};
    assert(m && typeof m === 'object' && !Array.isArray(m), 'invalid_policy', 'match must be an object');
    assert(Object.keys(m).every(k => ALLOWED_KEYS.has(k)), 'invalid_policy', `Entra match accepts only ${[...ALLOWED_KEYS].join(', ')}`);
    const tid = String(m.tenant_id ?? '').toLowerCase();
    const oid = String(m.object_id ?? '').toLowerCase();
    assert(GUID.test(tid) && GUID.test(oid), 'invalid_policy', 'match.tenant_id and match.object_id must be Entra GUIDs (tid and oid; display names are not matched)');
    const azp = m.azp === undefined ? undefined : String(m.azp).toLowerCase();
    assert(azp === undefined || GUID.test(azp), 'invalid_policy', 'match.azp must be an Entra application (client) id GUID');
    const role = m.role === undefined ? DEFAULT_ENTRA_ROLE : String(m.role);
    assert(ROLE.test(role), 'invalid_policy', 'match.role must be an app role value such as Workload.Exchange');
    assert(m.kind === undefined || KINDS.includes(m.kind), 'invalid_policy', `match.kind must be one of ${KINDS.join(', ')}`);
    assert(m.xms_act_fct === undefined || (typeof m.xms_act_fct === 'string' && XMS_ACT_FCT.test(m.xms_act_fct)), 'invalid_policy', 'match.xms_act_fct must be an Entra actor-fact string');
    return {
      tenant_id: tid,
      object_id: oid,
      role,
      ...(azp ? { azp } : {}),
      ...(m.kind ? { kind: m.kind } : {}),
      ...(m.xms_act_fct ? { xms_act_fct: m.xms_act_fct } : {})
    };
  },

  assertAvailable(_match, env) {
    assert(flagEnabled(env, 'entra_workloads'), 'provider_not_available', 'Entra workload policies await the operator Entra app registration; use GitHub or Google workload policies instead', 503);
  },

  /** The workloads a policy trusts, in words. */
  sourceText(match) {
    return `Entra principal ${match.object_id} in tenant ${match.tenant_id} with the role ${match.role}${match.azp ? `, through application ${match.azp}` : ''}${match.xms_act_fct ? `, acting as ${match.xms_act_fct}` : ''}`;
  },

  /** Per-tenant Entra v2.0 issuer; checked before fetching any signing key. */
  issuers(match) { return [`https://login.microsoftonline.com/${match.tenant_id}/v2.0`]; },

  /** Entra tokens target DBA's operator app API URI rather than the web issuer origin. */
  audience(_match, _issuer, env) { return env?.ENTRA_WORKLOAD_AUDIENCE || DEFAULT_ENTRA_AUDIENCE; },

  mismatch(claims, match) {
    // Delegated user tokens carry `scp`; workload policies accept app-only tokens only.
    if (claims.scp !== undefined) return 'scp';
    if (String(claims.tid ?? '').toLowerCase() !== match.tenant_id) return 'tid';
    if (String(claims.oid ?? '').toLowerCase() !== match.object_id) return 'oid';
    const roles = Array.isArray(claims.roles) ? claims.roles : [];
    if (!roles.includes(match.role)) return 'roles';
    if (match.azp !== undefined && String(claims.azp ?? claims.appid ?? '').toLowerCase() !== match.azp) return 'azp';
    if (match.xms_act_fct !== undefined && claims.xms_act_fct !== match.xms_act_fct) return 'xms_act_fct';
    return null;
  },

  describe(claims, match) {
    const azp = typeof claims.azp === 'string' ? claims.azp : typeof claims.appid === 'string' ? claims.appid : undefined;
    const wl = {
      tid: match.tenant_id,
      oid: match.object_id,
      role: match.role,
      ...(azp ? { azp: azp.slice(0, 100) } : {}),
      ...(match.kind ? { kind: match.kind } : {})
    };
    const label = match.kind ? match.kind.replace('_', ' ') : 'workload';
    return { wl, name: `Entra ${label} ${match.object_id.slice(0, 18)}` };
  }
};
