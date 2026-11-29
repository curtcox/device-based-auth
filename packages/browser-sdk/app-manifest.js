import { validateGrants, isNarrowing } from '../verify/src/grants.js';
import { parseAppOrigin } from './frame/origins.js';

const SITES = Object.freeze({ 'hashbin.org': 'hashbin', 'cronly.org': 'cronly', 'subetha.us': 'subetha' });
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = message => { throw Object.assign(new Error(message), { code: 'invalid_manifest', status: 400 }); };
const fields = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key));
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value);

/** Convert a manifest's dollar budget to an exact, nonnegative integer micro-dollar amount. */
export function manifestBudget(value) {
  const micros = Math.round(value * 1e6);
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || !Number.isSafeInteger(micros) || Math.abs(value * 1e6 - micros) > 0.000001) fail('Budgets must be nonnegative dollars with at most six decimal places');
  return micros;
}

/** Validate an app manifest and derive the single credential it requests (joined plan J5). */
export function appManifest(value, requestedBy) {
  if (!fields(value, ['dba_app', 'name', 'origins', 'purpose', 'grants', 'budget_usd_per_month']) || value.dba_app !== 1) fail('Expected a dba_app: 1 manifest');
  if (!text(value.name, 100) || !text(value.purpose, 1000)) fail('Manifest name and purpose must be plain text (100 and 1000 characters maximum)');
  const origin = parseAppOrigin(requestedBy)?.origin;
  if (!origin || !Array.isArray(value.origins) || value.origins.length < 1 || value.origins.length > 8) fail('Manifest requires requested_by and 1–8 app origins');
  const origins = value.origins.map(item => parseAppOrigin(item)?.origin);
  if (origins.some(item => !item) || new Set(origins).size !== origins.length || !origins.includes(origin)) fail('Manifest origins must be distinct exact origins and include requested_by');
  if (!Array.isArray(value.grants) || value.grants.length < 1 || value.grants.length > 3) fail('Manifest requires 1–3 site grants');
  const aud = []; const grants = [];
  const normalized = value.grants.map(grant => {
    if (!fields(grant, ['aud', 'actions', 'resources', 'budget_usd_per_month']) || !SITES[grant.aud] || aud.includes(grant.aud)) fail('Each manifest grant must name a distinct supported site');
    if (!Array.isArray(grant.actions) || grant.actions.length < 1 || grant.actions.length > 16 || !grant.actions.every(action => typeof action === 'string' && action.startsWith(`${SITES[grant.aud]}:`) && !action.includes('*') && !action.endsWith(':session') && action !== 'cronly:secrets:write')) fail('Manifest actions must be explicit permissions belonging to their site');
    if (grant.resources !== undefined && (!Array.isArray(grant.resources) || grant.resources.length > 64)) fail('Manifest resources must list at most 64 patterns');
    const budget = manifestBudget(grant.budget_usd_per_month);
    const issued = { actions: [...grant.actions], ...(grant.resources ? { resources: [...grant.resources] } : {}), limits: { spend_usd_per_month: budget / 1e6 } };
    if (validateGrants([issued]).length) fail('Invalid manifest grant');
    aud.push(grant.aud); grants.push(issued);
    return { aud: grant.aud, actions: issued.actions, ...(issued.resources ? { resources: issued.resources } : {}), budget_usd_per_month: budget / 1e6 };
  });
  const budget = manifestBudget(value.budget_usd_per_month);
  return { manifest: { dba_app: 1, name: value.name.trim(), purpose: value.purpose.trim(), origins, grants: normalized, budget_usd_per_month: budget / 1e6 },
    aud, grants, app: { name: value.name.trim(), origin }, budget_microdollars: budget };
}

/** An owner may narrow a manifest's request, including its overall budget, at approval. */
export function approveAppManifest(requested, { aud = requested.aud, grants = requested.grants, budget_usd_per_month = requested.manifest.budget_usd_per_month } = {}) {
  const budget = manifestBudget(budget_usd_per_month);
  // Delegation's isNarrowing deliberately requires identical limits. Here the owner can lower
  // the spend limit, while all other requested constraints still have to survive unchanged.
  const narrower = !validateGrants(grants).length && grants.every(child => requested.grants.some(parent =>
    child.limits?.spend_usd_per_month !== undefined && child.limits.spend_usd_per_month <= parent.limits.spend_usd_per_month && isNarrowing(child, { ...parent, limits: undefined })));
  if (!Array.isArray(aud) || !aud.length || !aud.every(site => requested.aud.includes(site)) || !narrower || budget > requested.budget_microdollars) fail('Approval may only narrow the requested audiences, grants and budgets');
  return { aud, grants, app: requested.app, budget_microdollars: budget };
}
