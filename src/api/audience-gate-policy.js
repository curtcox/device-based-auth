/**
 * The gates a site requires for one of its actions, or for signing in (spec/evaluation.md §3.8),
 * as an audience's owner sends them.
 */
import { assert } from '../utils/errors.js';
import { DAY_SECONDS } from '../utils/time.js';
import { GATE_KINDS, POLICY_REQUIREMENTS } from '../../packages/verify/src/grants.js';

const MEMBERS = ['require', 'kinds', 'fail_open', 'all'];
const REQUIREMENT_MEMBERS = ['kinds', 'approvals', 'people', 'min_wait_s', 'others_only'];
/** The kinds that count approvals, and the ones that count people. */
const COUNTING = ['circle', 'group', 'identity'];
const COUNTING_PEOPLE = ['circle', 'identity'];
const MAX_APPROVALS = 5;

const invalid = code => (condition, message) => assert(condition, code, message);
const refuse = invalid('invalid_catalog');

function checkMembers(value, known, path, what, refuse) {
  refuse(value && typeof value === 'object' && !Array.isArray(value), `${path} must be an object`);
  for (const key of Object.keys(value)) refuse(known.includes(key), `${path}.${key} is not a ${what} member (${known.join(', ')})`);
}

function checkKinds(kinds, path, refuse) {
  refuse(Array.isArray(kinds) && kinds.length >= 1 && kinds.every(k => GATE_KINDS.includes(k)) && new Set(kinds).size === kinds.length, `${path}.kinds must list different gate kinds from ${GATE_KINDS.join(', ')}`);
}

/** One of `all`. What no gate of its kinds could ever meet is refused, as a mistake. */
function checkRequirement(wanted, path, refuse) {
  checkMembers(wanted, REQUIREMENT_MEMBERS, path, 'requirement', refuse);
  checkKinds(wanted.kinds, path, refuse);
  const { kinds, approvals, people, min_wait_s, others_only } = wanted;
  const whole = (value, min, max) => value === undefined || (Number.isSafeInteger(value) && value >= min && value <= max);
  refuse(whole(approvals, 1, MAX_APPROVALS), `${path}.approvals must be 1–${MAX_APPROVALS}`);
  refuse(whole(people, 0, MAX_APPROVALS), `${path}.people must be 0–${MAX_APPROVALS}`);
  refuse(whole(min_wait_s, 0, DAY_SECONDS), `${path}.min_wait_s must be 0–${DAY_SECONDS} seconds`);
  refuse(others_only === undefined || typeof others_only === 'boolean', `${path}.others_only must be true or false`);
  refuse(!(approvals > 1) || kinds.some(k => COUNTING.includes(k)), `${path}.approvals above 1 needs circle, group or identity among its kinds: no other gate counts approvals`);
  refuse(!people || kinds.some(k => COUNTING_PEOPLE.includes(k)), `${path}.people needs circle or identity among its kinds: no other gate counts people`);
  refuse(!others_only || kinds.every(k => COUNTING.includes(k)), `${path}.others_only is for the kinds circle, group and identity: any other gate may be the account owner's own`);
}

/**
 * `require` gates (of `kinds`, if listed) on every grant used for the action, or `all`: one to
 * three requirements, each met by a separate gate entry. `fail_open: false` refuses allows by
 * timeout. A policy with `all` also says `kinds: []`, so that a verifier that does not know `all`
 * refuses instead of asking for less.
 * @returns {object | undefined} the policy to store, or undefined when it asks for nothing
 */
export function cleanGatePolicy(policy, path) {
  checkMembers(policy, MEMBERS, path, 'gate policy', refuse);
  const { require, kinds, fail_open, all } = policy;
  refuse(require === undefined || typeof require === 'boolean', `${path}.require must be true or false`);
  refuse(fail_open === undefined || typeof fail_open === 'boolean', `${path}.fail_open must be true or false`);
  const strict = fail_open === false ? { fail_open: false } : {};
  if (all !== undefined) {
    refuse(Array.isArray(all) && all.length >= 1 && all.length <= POLICY_REQUIREMENTS, `${path}.all must list 1–${POLICY_REQUIREMENTS} requirements`);
    all.forEach((wanted, i) => checkRequirement(wanted, `${path}.all[${i}]`, refuse));
    refuse(require !== false && (kinds === undefined || (Array.isArray(kinds) && !kinds.length)), `${path}.all replaces kinds and always requires gates: leave out kinds, and require or set it to true`);
    return { require: true, kinds: [], all: all.map(wanted => ({ ...wanted, kinds: [...wanted.kinds] })), ...strict };
  }
  if (kinds !== undefined) checkKinds(kinds, path, refuse);
  refuse(kinds === undefined || require === true, `${path}.kinds only applies with require: true`);
  const clean = { ...(require ? { require } : {}), ...(kinds ? { kinds: [...kinds] } : {}), ...strict };
  return Object.keys(clean).length ? clean : undefined;
}

const EXTRA_GATES = 2;

/**
 * More proof a site asks for on one decision (spec/credential.md §8): one or two requirements in
 * the form of `all`, always in the same order of members so that asking again finds the same
 * request. Their kinds must differ, because one gate is one approval, whatever asks for it.
 */
export function cleanExtraGates(extra) {
  if (extra === undefined) return undefined;
  const refuse = invalid('invalid_request');
  refuse(Array.isArray(extra) && extra.length >= 1 && extra.length <= EXTRA_GATES, `extra_gates must list 1–${EXTRA_GATES} requirements`);
  extra.forEach((wanted, i) => checkRequirement(wanted, `extra_gates[${i}]`, refuse));
  const kinds = extra.flatMap(wanted => wanted.kinds);
  refuse(new Set(kinds).size === kinds.length, 'extra_gates must not ask for one kind twice: ask for more approvals instead');
  return extra.map(wanted => Object.fromEntries(REQUIREMENT_MEMBERS.filter(key => wanted[key] !== undefined).map(key => [key, key === 'kinds' ? [...wanted.kinds].sort() : wanted[key]])));
}
