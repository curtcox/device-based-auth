/**
 * Moderation screening before operator-paid OpenAI calls (STATUS B17 VX10, OA7;
 * todo/openai_integration.md §11.3). An operator-paid call runs in devicebasedauth.org's own
 * OpenAI organization, so what it sends counts against the operator's standing, not the caller's.
 * Every text the request carries is screened first with OpenAI's free `omni-moderation-latest`, in
 * one request, and the call is refused when a category is flagged with high confidence (score at
 * least MODERATION_THRESHOLD; sexual content involving minors whenever flagged). Nothing is sent
 * to OpenAI's Responses API for a refused call, and nothing of its content is kept or logged: the
 * refusal names only the categories.
 *
 * Links are not screened (the vendor bills and polices the link owner's own organization), nor are
 * Claude and Gemini operator calls (their content is not sent to a second vendor).
 */
import { assert } from '../utils/errors.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { openaiImages } from './operator-media.js';

export const MODERATION_URL = 'https://api.openai.com/v1/moderations';
export const MODERATION_MODEL = 'omni-moderation-latest';
/** A flagged category at or above this score refuses the call. */
export const MODERATION_THRESHOLD = 0.8;
/** Refused whenever OpenAI flags them, whatever the score. */
const ALWAYS = new Set(['sexual/minors']);
/** One request: up to 32 strings of up to 32 768 characters, which covers a 1 MiB body. */
const ITEMS = 32;
const ITEM_CHARS = 32_768;
const TIMEOUT_MS = 10_000;

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Every caller-supplied text in a Responses request (checked by operator-families.js first). */
export function moderationTexts(body) {
  const out = [];
  const add = v => { if (typeof v === 'string' && v.trim()) out.push(v); };
  const parts = v => { if (typeof v === 'string') add(v); else if (Array.isArray(v)) for (const p of v) add(p?.text ?? p?.refusal); };
  add(body.instructions);
  if (typeof body.input === 'string') add(body.input);
  else if (Array.isArray(body.input)) {
    for (const item of body.input) {
      if (!isObject(item)) continue;
      parts(item.content);
      parts(item.output);
      add(item.arguments);
      add(item.input);
    }
  }
  return out;
}

/** The texts packed into at most ITEMS strings of at most ITEM_CHARS characters. */
export function moderationInput(texts) {
  const joined = texts.join('\n\n');
  const chunks = [];
  for (let i = 0; i < joined.length; i += ITEM_CHARS) chunks.push(joined.slice(i, i + ITEM_CHARS));
  if (chunks.length <= ITEMS) return chunks;
  // Longer than one request holds (only past the broker's 1 MiB body, never in practice): the
  // tail is folded into the last item rather than left unscreened.
  return [...chunks.slice(0, ITEMS - 1), chunks.slice(ITEMS - 1).join('')];
}

/** The categories a moderation answer refuses (empty when the call may go ahead). */
export function refusedCategories(answer) {
  const found = new Set();
  for (const r of Array.isArray(answer?.results) ? answer.results : []) {
    if (!isObject(r?.categories)) continue;
    for (const [name, flagged] of Object.entries(r.categories)) {
      if (flagged !== true) continue;
      const score = Number(r.category_scores?.[name]);
      if (ALWAYS.has(name) || score >= MODERATION_THRESHOLD) found.add(name);
    }
  }
  return [...found].sort();
}

/**
 * OpenAI's moderation answer for `input` (strings) with the operator's own token; throws 503
 * moderation_unavailable when OpenAI cannot screen it.
 */
export async function moderate(env, input, accessToken) {
  let response;
  try {
    response = await vendorFetch(env)(MODERATION_URL, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: MODERATION_MODEL, input })
    });
  } catch {
    response = null;
  }
  const answer = response?.ok ? await response.json().catch(() => null) : null;
  assert(answer && Array.isArray(answer.results) && answer.results.length, 'moderation_unavailable', 'OpenAI could not screen this text; try again', 503);
  return answer;
}

/**
 * Screen an operator-paid OpenAI request: its texts in one request, then each inline image
 * (operator-media.js, at most four) in a request of its own. Returns the refused categories
 * (empty to go ahead); throws 503 moderation_unavailable when OpenAI cannot screen it, since an
 * unscreened call is never sent.
 */
export async function screenOperatorCall(env, body, accessToken) {
  const texts = moderationTexts(body);
  const refused = new Set(texts.length ? refusedCategories(await moderate(env, moderationInput(texts), accessToken)) : []);
  for (const url of openaiImages(body)) {
    for (const c of refusedCategories(await moderate(env, [{ type: 'image_url', image_url: { url } }], accessToken))) refused.add(c);
  }
  return [...refused].sort();
}
