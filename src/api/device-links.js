import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { price } from '../utils/pricing.js';
import { AUDIENCE_NAME } from '../durable-objects/registry-do.js';
import { HOME_RULE_LIMITS } from '../durable-objects/account/home-links.js';
import { DEVICE_KEY_ID } from '../../packages/verify/src/device-key.js';
import { ACCOUNT_ID } from '../../packages/verify/src/grantors.js';
import { validateGrants } from '../../packages/verify/src/grants.js';
import { finishRevoke } from './credentials.js';
import { makeInvitation } from '../services/invitations.js';

const V1 = '/api/v1';
// Revocations one rule change makes at once; a credential past this is still refused renewal.
export const RULE_REVOKE_BATCH = 200;

/**
 * Optional owner links (spec/home-links.md, todo/device_principals.md DP1): what a home account's
 * linked devices hold from other accounts, and which of them may accept which sites from others.
 */
export const DEVICE_LINK_ROUTES = [
  { method: 'GET', path: `${V1}/held`, access: 'credentials:read', handler: 'device-links', summary: 'Credentials other accounts issued to devices linked to this account (link_home, spec/home-links.md): issuer account, cid, dk, device name, aud, actions, exp. ?dk= filters to one device; ?cursor= pages.' },
  { method: 'DELETE', path: `${V1}/held/:acct/:cid`, access: 'credentials:revoke', handler: 'device-links', summary: 'Make a linked device give up a credential another account issued it: revoked in the issuing account, at once and for good.' },
  { method: 'GET', path: `${V1}/home-rules`, access: 'credentials:read', handler: 'device-links', summary: 'Home rules: per audience (and optionally actions), which linked devices (by dk) may accept credentials for it from other accounts.' },
  { method: 'PUT', path: `${V1}/home-rules/:audience`, access: 'credentials:issue', handler: 'device-links', billable: 'trust_change', summary: 'Set the home rule for an audience: { devices: [dk…], actions?: [action…] }. Linked devices not listed are refused such credentials from other accounts, and those they hold are revoked.' },
  { method: 'DELETE', path: `${V1}/home-rules/:audience`, access: 'credentials:issue', handler: 'device-links', summary: 'Remove the home rule for an audience: any linked device may accept it from other accounts again.' },
  { method: 'POST', path: `${V1}/invitations`, access: 'credentials:issue', handler: 'device-links', summary: 'Make an invitation: { aud, grants, lifetime_seconds?, expires_in_seconds? (default 7 days, at most 30) }. A device that enrolls with it asks for exactly that, and only this account can approve it. Signed, not stored; free.' }
];

/** A home rule's { devices, actions? } checked. */
export function cleanHomeRule(body) {
  assert(body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).every(k => ['devices', 'actions'].includes(k)), 'invalid_home_rule', 'A home rule is { devices: [dk…], actions?: [action…] }');
  const { devices, actions = null } = body;
  assert(Array.isArray(devices) && devices.length <= HOME_RULE_LIMITS.devices && devices.every(d => typeof d === 'string' && DEVICE_KEY_ID.test(d)) && new Set(devices).size === devices.length,
    'invalid_home_rule', `devices must list up to ${HOME_RULE_LIMITS.devices} distinct device key ids (dk_…); an empty list lets none of your linked devices accept it`);
  if (actions !== null) {
    assert(Array.isArray(actions) && actions.length >= 1 && actions.length <= HOME_RULE_LIMITS.actions && new Set(actions).size === actions.length, 'invalid_home_rule', `actions must list 1–${HOME_RULE_LIMITS.actions} distinct actions, or be left out to cover the whole audience`);
    const problems = actions.includes('*') ? [] : validateGrants([{ actions }]);
    assert(!problems.length, 'invalid_home_rule', problems.join('; ').replace(/grants\[0\]\./g, ''));
  }
  return { devices, actions };
}

/** Revoke, in their issuing accounts, held credentials a home rule now refuses. */
async function revokeRefused(env, account, refused) {
  const revoked = []; const failed = [];
  for (const held of refused.slice(0, RULE_REVOKE_BATCH)) {
    try {
      const result = await finishRevoke(env, held.acct, await rpc(env.ACCOUNTS, held.acct, 'revoke', { cid: held.cid, home: account, reason: 'refused by the device\'s home account' }));
      if (result.count) revoked.push({ acct: held.acct, cid: held.cid });
    } catch { failed.push({ acct: held.acct, cid: held.cid }); }
  }
  return { revoked, failed, remaining: Math.max(0, refused.length - RULE_REVOKE_BATCH) };
}

export async function deviceLinks(route, request, env, auth) {
  const { acct, cid, audience } = route.params;
  if (route.path.endsWith('/invitations')) return makeInvitation(env, auth.account, await readJson(request, 32768));
  if (route.path.endsWith('/held')) {
    const url = new URL(request.url);
    return rpc(env.ACCOUNTS, auth.account, 'list-held', { cursor: url.searchParams.get('cursor') || undefined, dk: url.searchParams.get('dk') || undefined });
  }
  if (route.path.endsWith('/held/:acct/:cid')) {
    assert(ACCOUNT_ID.test(acct) && /^crd_[A-Za-z0-9]+$/.test(cid), 'not_found', 'This account has no linked device holding that credential', 404);
    await rpc(env.ACCOUNTS, auth.account, 'get-held', { acct, cid });
    let result;
    try { result = await finishRevoke(env, acct, await rpc(env.ACCOUNTS, acct, 'revoke', { cid, home: auth.account, reason: 'given up by the device\'s home account' })); }
    catch (error) {
      // Gone from its issuer already (aged out): only the entry here is left to drop.
      if (error.code !== 'not_found') throw error;
      await rpc(env.ACCOUNTS, auth.account, 'held-update', { acct, cid, revoked: true });
      result = { count: 0 };
    }
    return { given_up: { acct, cid }, revoked: result.count > 0 };
  }
  if (route.path.endsWith('/home-rules')) return rpc(env.ACCOUNTS, auth.account, 'list-home-rules');
  assert(AUDIENCE_NAME.test(audience), 'invalid_audience', 'Name an audience (a lower-case DNS name)');
  if (request.method === 'DELETE') return rpc(env.ACCOUNTS, auth.account, 'set-home-rule', { audience, rule: null });
  const rule = cleanHomeRule(await readJson(request, 16384));
  const set = await rpc(env.ACCOUNTS, auth.account, 'set-home-rule', { audience, rule, price: price('trust_change'), charge_id: randomId('hrule') });
  const { refused, ...out } = set;
  return { ...out, ...(refused.length ? await revokeRefused(env, auth.account, refused) : { revoked: [], failed: [], remaining: 0 }), cost_microdollars: set.charged };
}
