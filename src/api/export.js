import { assert } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { b64u, unb64uJson } from '../../packages/verify/src/index.js';

/** The export format this answers (spec/account-export.md). */
export const EXPORT_FORMAT = 'dba-account-export/1';

const encode = next => next ? b64u(JSON.stringify(next)) : null;
function decode(cursor) {
  if (!cursor) return null;
  try { return unb64uJson(cursor); }
  catch { assert(false, 'invalid_cursor', 'Unknown export cursor', 400); }
}

/**
 * GET /api/v1/export[?cursor=…]: one page of the account-wide export (^account-export). The first
 * page has every small section plus the first EXPORT_PAGE records of each paged one; follow
 * next_cursor until it is null. Each page is charged `export` (reserved before anything is read).
 */
export async function accountExport(request, env, auth) {
  const cursor = decode(new URL(request.url).searchParams.get('cursor'));
  const page = await rpc(env.ACCOUNTS, auth.account, 'export-page', { cursor });
  const { next, cost_microdollars, ...sections } = page;
  const audiences = cursor === null ? { audiences: (await rpc(env.REGISTRY, 'global', 'list', { owner: auth.account })).items } : {};
  return { format: EXPORT_FORMAT, account: auth.account, exported_at: new Date().toISOString(), first_page: cursor === null, ...sections, ...audiences, next_cursor: encode(next), cost_microdollars };
}
