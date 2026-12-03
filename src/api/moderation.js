/**
 * POST /api/v1/openai/moderations (STATUS B17 VX10, OA8 §11.4): OpenAI's free
 * `omni-moderation-latest` run in devicebasedauth.org's own OpenAI organization, for sites that
 * screen what their users publish (subetha's topic moderation, later hashbin's dispute triage).
 * OpenAI charges nothing; the account pays `moderation` per call from its balance, so a device
 * grant must name the model (`openai/omni-moderation-latest` under `models:invoke`) and list
 * `balance` in `limits.payers`, and its `spend_usd_per_month` caps it. Off with the operator payer
 * (flag `operator_payers` and the operator's OpenAI organization).
 *
 * The answer is OpenAI's per-input verdicts (`flagged`, `categories`, `category_scores`) and DBA's
 * own reading of them: `refused` lists the categories at or above MODERATION_THRESHOLD (and
 * sexual/minors whenever flagged), the bar DBA's operator-paid calls are held to. The text is not
 * kept or logged.
 */
import { assert, readText } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { requireModelGrant } from './broker.js';
import { operatorOffered, operatorToken } from '../services/broker-operator.js';
import { MODERATION_MODEL, MODERATION_THRESHOLD, moderate, refusedCategories } from '../services/operator-moderation.js';

const MAX_BODY = 256 * 1024;
const MAX_ITEMS = 32;
const MAX_CHARS = 32_768;
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function cleanInput(text) {
  let body;
  try { body = JSON.parse(text); } catch { assert(false, 'invalid_json', 'The body is not valid JSON'); }
  assert(isObject(body), 'invalid_request', 'The body must be a JSON object');
  const extra = Object.keys(body).filter(k => k !== 'input' && k !== 'model');
  assert(!extra.length, 'invalid_request', `Unknown members: ${extra.join(', ')}`);
  assert(body.model === undefined || body.model === MODERATION_MODEL, 'model_not_offered', `Only ${MODERATION_MODEL} is offered`, 400);
  const input = typeof body.input === 'string' ? [body.input] : body.input;
  assert(Array.isArray(input) && input.length >= 1 && input.length <= MAX_ITEMS && input.every(s => typeof s === 'string' && s.length >= 1 && s.length <= MAX_CHARS),
    'invalid_request', `input is a string or 1–${MAX_ITEMS} strings, each 1–${MAX_CHARS} characters`);
  return input;
}

const verdict = r => ({
  flagged: r?.flagged === true,
  categories: Object.fromEntries(Object.entries(isObject(r?.categories) ? r.categories : {}).map(([k, v]) => [k, v === true])),
  category_scores: Object.fromEntries(Object.entries(isObject(r?.category_scores) ? r.category_scores : {}).filter(([, v]) => typeof v === 'number'))
});

/** Screen up to 32 texts; `moderation` is charged once OpenAI is called and stands whatever it answers. */
export async function openaiModeration(route, request, env, auth) {
  const input = cleanInput(await readText(request, MAX_BODY));
  const cap = requireModelGrant(auth, 'openai', MODERATION_MODEL, undefined, undefined, [], [], 'balance');
  assert(operatorOffered(env, 'openai'), 'payer_not_available', 'Moderation runs in devicebasedauth.org\'s own OpenAI organization, which is not offered yet', 409, { payer: 'balance' });
  const operator = await operatorToken(env, 'openai');
  const paid = await rpc(env.ACCOUNTS, auth.account, 'moderation-charge', { price: price('moderation'), ...(cap ? { credential_cap: cap } : {}) });
  const answer = await moderate(env, input, operator.access_token);
  const refused = refusedCategories(answer);
  return new Response(JSON.stringify({ model: MODERATION_MODEL, flagged: refused.length > 0, refused, threshold: MODERATION_THRESHOLD, results: answer.results.map(verdict), cost_microdollars: paid.cost_microdollars }), {
    status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'DBA-Payer': 'balance', 'DBA-Cost-Microdollars': String(paid.cost_microdollars) }
  });
}
