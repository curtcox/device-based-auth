/**
 * Pure VX3 grant evaluation and resource-narrowing helpers (STATUS B17 VX3).
 *
 * Shared by token handout (`handoutToken`) and the grant-enforcing proxy (`proxyRequest`)
 * across GitHub, Microsoft Graph and Google Workspace operator-app adapters.
 */
import { assert } from '../../utils/errors.js';
import { parseResource } from '../registry.js';
import { evaluateGrants, actionMatches } from '../../../packages/verify/src/grants.js';

/**
 * Evaluate whether `auth` allows `action` on ALL `resources` for `adapter.audience`.
 * Device/workload credentials must name `adapter.audience` in `aud` and pass every resource
 * (`repo:<id>`, `ref:...`, `path:...`, `workflow:...`, `environment:...`, `drive:...`, `sheet:...`)
 * against one matching grant. Sessions are allowed directly; API keys are refused.
 */
export function evaluateProviderAccess(adapter, auth, action, resources = [], now = Math.floor(Date.now() / 1000)) {
  if (auth.session) return { allow: true, grants: null };
  assert(auth.kind === 'device' && auth.device?.payload, 'forbidden', `Use a device or workload credential for ${adapter.audience}`, 403);
  const payload = auth.device.payload;
  assert(payload.aud.includes(adapter.audience), 'wrong_audience', `Credential is not valid for ${adapter.audience}`, 403);
  const matching = [];
  for (let i = 0; i < payload.grants.length; i++) {
    const grant = payload.grants[i];
    if (!grant.actions.some(p => actionMatches(p, action))) continue;
    const checks = resources.length ? resources : [undefined];
    const grantResources = grant.resources || ['*'];
    if (grantPassForResources(adapter, grant, grantResources, action, checks, auth, now)) matching.push(grant);
  }
  assert(matching.length > 0, 'forbidden', `This credential is not granted ${action}${resources.length ? ` on ${resources.join(', ')}` : ''}`, 403, { action, resources });
  return { allow: true, grants: matching };
}

/**
 * Check a single grant against `action` and the extracted resources of one request.
 * Every resource kind constrained by the grant MUST match at least one extracted resource of that
 * kind (fail-closed if the request did not supply that kind); plus the grant must pass
 * time/where/net/attestation via `evaluateGrants`.
 */
function grantPassForResources(adapter, grant, grantResources, action, extractedResources, auth, now) {
  const ctxBase = { now, action, online: true, location: auth.device?.location, attestation: auth.device?.payload?.device?.attestation };
  if (grantResources.includes('*')) {
    return evaluateGrants([grant], { ...ctxBase, resource: extractedResources[0] }).allow;
  }
  const byKind = new Map();
  for (const pattern of grantResources) {
    const parsed = parseResource(adapter.id, pattern);
    const kind = parsed?.kind ?? pattern.split(':')[0];
    if (!byKind.has(kind)) byKind.set(kind, []);
    byKind.get(kind).push(pattern);
  }
  const extracted = extractedResources.filter(Boolean);
  for (const [, patterns] of byKind) {
    const synthetic = { ...grant, resources: patterns };
    const matched = extracted.some(res => evaluateGrants([synthetic], { ...ctxBase, resource: res }).allow);
    if (!matched) return false;
  }
  return true;
}

/** Does a grant constrain any resource kind that cannot be enforced by a handed-out vendor token? */
export function grantHasProxyOnlyResources(adapter, grant) {
  for (const res of grant.resources || []) {
    if (res === '*') continue;
    const parsed = parseResource(adapter.id, res);
    const kind = parsed?.kind ?? res.split(':')[0];
    if (!adapter.narrowableKinds.has(kind)) return true;
  }
  return false;
}

/** Extract numeric repo ids allowed by a set of grants from an installation's repositories. */
export function allowedRepoIdsFromGrants(adapter, grants, repositories, requestedIds) {
  const allInstallIds = Object.keys(repositories || {});
  const candidates = Array.isArray(requestedIds) && requestedIds.length
    ? requestedIds.map(String)
    : allInstallIds;
  for (const id of candidates) {
    assert(Object.hasOwn(repositories || {}, id), `${adapter.id}_repo_not_in_installation`, `Repository ${id} is not in this ${adapter.name} installation`, 404);
  }
  if (!grants) return candidates;
  const matched = candidates.filter(id => {
    const repo = repositories[id];
    return grants.some(g => {
      const resources = g.resources || ['*'];
      if (resources.includes('*')) return true;
      const repoPatterns = resources.filter(r => r.startsWith('repo:'));
      if (!repoPatterns.length) return true;
      return repoPatterns.some(p => p === `repo:${id}` || (repo?.owner_id && p === `repo:${repo.owner_id}/*`));
    });
  });
  assert(matched.length > 0, 'forbidden', 'None of the requested repositories are permitted by this credential', 403);
  return matched;
}
