/**
 * Vendor list prices for operator-paid model calls (VX10 `balance` payer), in µ$ per million
 * tokens: what the operator's own vendor organization pays. `long` applies above `above` prompt
 * tokens. A model not listed here cannot be operator-paid.
 * - Claude: Anthropic's first-party rates (checked 2026-11-03); a cache write at 2× input (the
 *   one-hour rate, the dearer one).
 * - OpenAI: developers.openai.com/api/docs/pricing, Standard tier (checked 2026-12-02); long
 *   context above 272K input tokens; cache_write is the 30-minute rate (the 12-hour one is twice
 *   it, so services/operator-families.js counts 12-hour write tokens twice).
 * - Gemini: Vertex AI Standard, cloud.google.com/model-garden/pricing (checked 2026-12-02), the
 *   non-global endpoint rates (10% above global, so whichever endpoint the operator uses is
 *   covered); Carbon and Argon at their prices from 2026-12-01; Neon and Hydrogen cache writes at
 *   the rate Google starts charging 2027-01-12 (only bounds a hold: explicit caches are refused).
 */
const m = n => Math.round(n * 1_000_000);
export const OPERATOR_MODELS = Object.freeze({
  claude: Object.freeze({
    'claude-fable-5-2': { input: m(8), cache_write: m(16), output: m(40), cache_read: m(0.2) },
    'claude-opus-5-5': { input: m(4), cache_write: m(8), output: m(20), cache_read: m(0.2) },
    'claude-sonnet-5-5': { input: m(2), cache_write: m(4), output: m(10), cache_read: m(0.1) },
    'claude-haiku-5-5': { input: m(0.1), cache_write: m(0.2), output: m(0.5), cache_read: m(0.1), long: { above: 100_000, input: m(0.5), cache_write: m(1), output: m(2.5), cache_read: m(0.5) } }
  }),
  openai: Object.freeze({
    'gpt-6.2-astra': { input: m(8), cache_write: m(10), output: m(40), cache_read: m(0.4), long: { above: 272_000, input: m(16), cache_write: m(20), output: m(60), cache_read: m(0.8) } },
    'gpt-6.2-sol': { input: m(2), cache_write: m(2.5), output: m(10), cache_read: m(0.1), long: { above: 272_000, input: m(4), cache_write: m(5), output: m(15), cache_read: m(0.2) } },
    'gpt-6.1-terra': { input: m(1), cache_write: m(1.25), output: m(5), cache_read: m(0.05), long: { above: 272_000, input: m(2), cache_write: m(2.5), output: m(7.5), cache_read: m(0.1) } },
    'gpt-6-luna': { input: m(0.1), cache_write: m(0.125), output: m(0.5), cache_read: m(0.01), long: { above: 272_000, input: m(0.2), cache_write: m(0.25), output: m(0.75), cache_read: m(0.02) } }
  }),
  gemini: Object.freeze({
    'gemini-4-neon': { input: m(3.3), cache_write: m(4.125), output: m(16.5), cache_read: m(0.165) },
    'gemini-4-hydrogen': { input: m(1.65), cache_write: m(2.0625), output: m(8.25), cache_read: m(0.0825) },
    'gemini-4-carbon': { input: m(4.4), cache_write: m(4.4), output: m(22), cache_read: m(0.22) },
    'gemini-4-argon': { input: m(4.4), cache_write: m(4.4), output: m(22), cache_read: m(0.22) }
  })
});

/**
 * The vendor's list cost of one call's usage in µ$ (not rounded): usage is
 * { input, cache_write, cache_read, output } tokens.
 */
export function operatorListCost(family, model, usage) {
  const base = OPERATOR_MODELS[family]?.[model];
  if (!base) throw new Error(`no operator rate for ${family}/${model}`);
  const prompt = usage.input + usage.cache_write + usage.cache_read;
  const r = base.long && prompt > base.long.above ? base.long : base;
  return (usage.input * r.input + usage.cache_write * r.cache_write + usage.cache_read * r.cache_read + usage.output * r.output) / 1e6;
}
