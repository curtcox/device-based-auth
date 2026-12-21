import { assert } from '../utils/errors.js';
import { price } from '../utils/pricing.js';
import { describeGrant, grantsNarrow } from '../../packages/verify/src/grants.js';
import { requireDbaActionsWithinScopes } from '../auth/reverify.js';
import { checkSealingKey, sealTo } from '../../packages/verify/src/sealed.js';
import { makeEnrollmentToken, tokenInput } from './enrollment-tokens.js';
import { exactly } from './change-text.js';

/**
 * The change kind that makes an enrollment token (todo/owner_requests.md, ^enrollment-token-requests),
 * so a headless machine can enroll without a browser. The owner reads the token's grants in full,
 * as an enrollment approval shows them, and what it may cost. Its secret is sealed to the asker's
 * one-time key and collected once, like an API key's; listing and revoking need no approval.
 */

const FIELDS = ['name', 'aud', 'grants', 'lifetime_seconds', 'max_uses', 'expires_in_days', 'seal_to'];

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** A credential lifetime in the largest whole unit. */
const lasting = seconds => seconds % 86400 === 0 ? plural(seconds / 86400, 'day') : seconds % 3600 === 0 ? plural(seconds / 3600, 'hour') : plural(seconds, 'second');

/** Could the token give devices more than the asker holds itself? Then the owner must see that. */
function widerThanAsker(auth, { aud, grants }) {
  if (auth.device) return !(aud.every(name => auth.device.payload.aud.includes(name)) && grantsNarrow(grants, auth.device.payload.grants));
  try { requireDbaActionsWithinScopes(auth, grants); return false; } catch { return true; }
}

/** What the owner approves, in full. */
function tokenText(input, wider) {
  const { name, aud, grants, lifetime_seconds, max_uses, expires_in_days } = input;
  const each = price('issue');
  return [
    `Create an enrollment token “${name}”: for ${plural(expires_in_days, 'day')} after you approve, up to ${plural(max_uses, 'device')} that hold it may enroll for ${aud.join(', ')} without asking you, each getting a credential lasting up to ${lasting(lifetime_seconds)} that may ${grants.map(grant => describeGrant(grant).replace(/^May /, '').replace(/\.$/, '')).join('; and ')}`,
    `Each enrollment costs ${each} µ$ from your balance (${max_uses * each} µ$ if all are used)`,
    ...(wider ? ['WIDER than the asker, which may not do all of this itself'] : []),
    'Only the asker can read its secret'
  ].join('. ');
}

export const TOKEN_CHANGES = {
  enrollment_token_create: {
    scope: 'credentials:issue',
    async prepare(env, account, params, auth) {
      exactly(params, FIELDS);
      const input = await tokenInput(env, account, params);
      let seal_to;
      try { seal_to = await checkSealingKey(params.seal_to); } catch (error) { assert(false, 'invalid_change', `seal_to must be the public P-256 key (JWK) the secret is sealed to: ${error.message}`); }
      return { params: { ...input, seal_to }, summary: tokenText(input, widerThanAsker(auth, input)) };
    },
    async apply(env, account, { seal_to, ...input }, { id }) {
      const { token, ...made } = await makeEnrollmentToken(env, account, input, id.replace(/^chg_/, 'etk_'));
      return { id: made.id, name: made.name, max_uses: made.max_uses, expires_at: made.expires_at, sealed: await sealTo(seal_to, token) };
    }
  }
};
