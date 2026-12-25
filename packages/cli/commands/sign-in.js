/**
 * `dba sign-in URL` (spec/device-sign-in.md): this device signs in, as itself, to a site that signs
 * devices in. URL is where the site's "Sign in with devicebasedauth.org" leads; the answer is the
 * address to open to finish, which carries a code only that site's own browser session can use.
 */
import { UsageError, ApiError } from '../errors.js';
import { secondsOption } from '../args.js';
import { DEFAULT_APPROVAL_WAIT_SECONDS } from '../approval-wait.js';
import { out, note, usableDevice } from './profile.js';

const USAGE = 'Usage: dba sign-in URL [--wait SECONDS] [--json]\nURL is the address the site\'s "Sign in with devicebasedauth.org" opens (…/oauth/authorize?client_id=…)';
const FIELDS = ['client_id', 'redirect_uri', 'response_type', 'scope', 'state', 'nonce', 'code_challenge', 'code_challenge_method', 'acr_values', 'claims', 'id_token_hint', 'sub'];
const clean = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '');

/** The site's authorization request in a sign-in address at `origin`. */
export function signInRequest(address, origin) {
  let url; try { url = new URL(address); } catch { throw new UsageError(USAGE); }
  if (url.origin !== new URL(origin).origin || !['/oauth/authorize', '/authorize', '/authorize.html'].includes(url.pathname)) throw new UsageError(`Expected a sign-in address at ${origin}.\n${USAGE}`);
  const body = Object.fromEntries(FIELDS.filter(f => url.searchParams.has(f)).map(f => [f, url.searchParams.get(f)]));
  if (!body.client_id || !body.redirect_uri) throw new UsageError(USAGE);
  return body;
}

export async function signInCommand(profile, { options, positionals: [address] }, { sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const body = signInRequest(address, profile.origin);
  const wait = secondsOption(options.wait, 'wait') ?? DEFAULT_APPROVAL_WAIT_SECONDS;
  const device = await usableDevice(profile);
  let told = null;
  for (let waited = 0; ;) {
    const result = await profile.client.request('POST', '/api/v1/device-sign-in', { body, device });
    if (result.redirect) {
      if (options.json) out(JSON.stringify({ allow: !result.denied, ...(result.denied ? { code: result.denied } : {}), redirect: result.redirect }));
      else if (result.denied) out(`Refused: ${clean(result.denied)} (${clean(new URL(result.redirect).searchParams.get('error_description'))})`);
      else out(result.redirect);
      if (!result.denied && !options.json) note(`Open this address in the browser that asked, within a minute, to finish signing in to ${body.client_id}.`);
      return result.denied ? 1 : 0;
    }
    const { id, approve_url, retry_after = 2 } = result.gate_request;
    if (told !== id) {
      note(`Waiting for approval (request ${id})…`);
      if (approve_url) note(`Approve with a code or security key at ${approve_url}`);
      told = id;
    }
    if (waited >= wait) throw new ApiError('Gave up waiting for the sign-in to be approved.', 'approval_timeout');
    waited += retry_after; await sleep(retry_after * 1000);
  }
}
