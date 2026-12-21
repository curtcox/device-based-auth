/**
 * Input checks the model-broker routes share. Each refuses before anything is charged, with the
 * same code and message whichever route is called.
 */
import { assert, readText } from '../utils/errors.js';
import { GRANT_LINK_ID } from '../../packages/verify/src/model-limits.js';
import { BROKER_MAX_BODY } from './broker.js';

const CURSOR = /^[A-Za-z0-9_=-]{1,256}$/;


/** The request's JSON, whatever its type; the route's own check says what it must be. */
export async function readBrokerJson(request) {
  const text = await readText(request, BROKER_MAX_BODY);
  try { return JSON.parse(text); }
  catch { return assert(false, 'invalid_json', 'The body is not valid JSON'); }
}

/** `link` is optional: without one the account's first live link that serves the call pays. */
export function checkLink(link) {
  assert(link === undefined || (typeof link === 'string' && GRANT_LINK_ID.test(link)), 'invalid_link', 'link must be a link id (lnk_…)');
  return link;
}

/** The `link` query parameter. */
export const linkParam = params => checkLink(params.get('link') ?? undefined);

/** Refuse the members a cleaner did not take out of the body by name. */
export function noOtherMembers(rest) {
  const extra = Object.keys(rest);
  assert(!extra.length, 'invalid_request', `Unknown members: ${extra.join(', ')}`);
}

/** Refuse query parameters outside `allowed`. */
export function onlyParams(params, allowed) {
  for (const key of params.keys()) assert(allowed.includes(key), 'invalid_request', `Unknown query parameter "${key}"`);
}

const cursor = (value, key) => assert(CURSOR.test(value), 'invalid_request', `${key} has an invalid format`);

// In the order they are forwarded.
const LIST_CHECKS = {
  limit: value => assert(/^\d{1,3}$/.test(value) && Number(value) >= 1 && Number(value) <= 100, 'invalid_request', 'limit must be 1–100'),
  after: cursor,
  before: cursor,
  after_id: cursor,
  before_id: cursor,
  order: value => assert(value === 'asc' || value === 'desc', 'invalid_request', 'order must be asc or desc'),
  filter: value => assert(['in_progress', 'completed', 'failed', 'cancelled'].includes(value), 'invalid_request', 'Invalid filter value')
};

/**
 * A vendor list call's paging parameters.
 * @param {URLSearchParams} params
 * @param {string[]} allowed the parameters this list takes, besides `link`
 * @returns {{ link: string|undefined, query: string }} `query` starts with "?", or is empty
 */
export function listQuery(params, allowed) {
  onlyParams(params, [...allowed, 'link']);
  const link = linkParam(params);
  const out = new URLSearchParams();
  for (const [key, check] of Object.entries(LIST_CHECKS)) {
    const value = params.get(key);
    if (value === null) continue;
    check(value, key);
    out.set(key, value);
  }
  return { link, query: out.size ? `?${out}` : '' };
}
