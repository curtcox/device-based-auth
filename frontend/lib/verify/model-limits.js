// Generated from packages/verify/src/model-limits.js by scripts/sync-browser-lib.mjs. Do not edit.
/**
 * Model-broker grant caveats (STATUS B17 VX10, spec/evaluation.md §3.5): audience-enforced limits
 * on model calls — output token caps, allowed payers in preference order, and pinned provider link
 * ids. Validated by every verifier and returned in `caveats` for the broker to enforce.
 */

export const BROKER_PAYERS = Object.freeze(['linked', 'link', 'balance']);
export const MAX_OUTPUT_TOKENS = 64_000;
export const MAX_GRANT_LINKS = 16;
export const GRANT_LINK_ID = /^lnk_[0-9A-Z]{16}$/;
export const MODEL_LIMIT_KEYS = Object.freeze(['max_output_tokens', 'payers', 'links']);
export const CAVEAT_KEYS = Object.freeze(['spend_usd_per_month', ...MODEL_LIMIT_KEYS]);

function distinctStrings(value, max, test) {
  return Array.isArray(value) && value.length >= 1 && value.length <= max
    && value.every(item => typeof item === 'string' && test(item))
    && new Set(value).size === value.length;
}

/** Append validation errors for model-broker members of `grant.limits`. */
export function validateModelLimits(limits, path, errors) {
  const { max_output_tokens: output, payers, links } = limits;
  if (output !== undefined && !(Number.isSafeInteger(output) && output >= 1 && output <= MAX_OUTPUT_TOKENS)) {
    errors.push(`${path}.max_output_tokens must be an integer from 1 to ${MAX_OUTPUT_TOKENS.toLocaleString('en-US')}`);
  }
  if (payers !== undefined && !distinctStrings(payers, BROKER_PAYERS.length, p => BROKER_PAYERS.includes(p))) {
    errors.push(`${path}.payers must list 1–${BROKER_PAYERS.length} distinct payers from ${BROKER_PAYERS.join(', ')}`);
  }
  if (links !== undefined && !distinctStrings(links, MAX_GRANT_LINKS, l => GRANT_LINK_ID.test(l))) {
    errors.push(`${path}.links must list 1–${MAX_GRANT_LINKS} distinct link ids like "lnk_…"`);
  }
}

/** Audience-enforced caveats carried by a grant's `limits` (shallow-copying lists). */
export function grantCaveats(grant) {
  const limits = grant?.limits;
  if (!limits || typeof limits !== 'object') return {};
  const out = {};
  for (const key of CAVEAT_KEYS) {
    if (limits[key] !== undefined) out[key] = Array.isArray(limits[key]) ? [...limits[key]] : limits[key];
  }
  return out;
}

/** Plain-English clauses for describeGrant. */
export function describeModelLimits(limits) {
  if (!limits) return [];
  const parts = [];
  if (limits.max_output_tokens !== undefined) parts.push(`at most ${limits.max_output_tokens} output tokens per model call`);
  if (Array.isArray(limits.payers) && limits.payers.length) parts.push(`paying via ${limits.payers.join(', then ')}`);
  if (Array.isArray(limits.links) && limits.links.length) {
    const joined = limits.links.length === 1 ? limits.links[0] : `${limits.links.slice(0, -1).join(', ')} or ${limits.links.at(-1)}`;
    parts.push(`only through provider link${limits.links.length > 1 ? 's' : ''} ${joined}`);
  }
  return parts;
}
