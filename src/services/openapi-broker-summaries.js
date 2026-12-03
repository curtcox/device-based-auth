/** Per-route model-broker docs (VX10), shared by OpenAPI and llms-full.txt. */
const GRANT_RULES = 'Needs models:invoke; device grants restrict resources (<family>/<model>), limits.spend_usd_per_month (402 credential_budget_reached), limits.max_output_tokens (403 output_limit_exceeded), limits.payers (403 payer_not_granted), limits.links (403 link_not_granted; auto-selects a single permitted link) and limits.tools (403 tools_not_granted when absent; sessions/API keys allow client functions and require DBA-Allow-Server-Tools for server tools). Remote MCP, containers and unknown tool types fail closed (400 tools_not_allowed). Charges broker_fee (D37).';

export function brokerSummary(route) {
  if (route.handler === 'broker') {
    if (route.family === 'claude') {
      return `Claude Messages API broker (VX10) through an Anthropic, Google Vertex (project_id+region) or Azure Foundry (foundry_resource) link. Body is Anthropic Messages plus optional link (lnk_…) or payer (link|balance); max_tokens 1–64,000; streams when stream is true; returns DBA-Payer, DBA-Link, DBA-Cost-Microdollars. payer balance (flag operator_payers, off until the operator registrations) is operator-paid: text, tool and thinking content only on the models priced in OPERATOR_MODELS; broker_fee plus a hold of the most the call can cost, then ceil(1.64 × list cost) + operator_tokens for the reported usage (DBA-Token-Cost-Microdollars; a stream returns DBA-Hold-Microdollars and settles when it ends). Never used unless the call names it or a device grant lists it in limits.payers (tried in that order when no live link can pay). ${GRANT_RULES}`;
    }
    if (route.family === 'openai') {
      return `OpenAI Responses API broker (VX10) through an OpenAI or Azure Foundry link. Body is OpenAI Responses plus optional link (lnk_…) or payer (link|balance; balance as for Claude: text and function/custom tools only, default prompt caching, no service_tier, on the models in OPERATOR_MODELS); max_output_tokens 1–64,000; store forced false (true only for background: true, not streamed); per-account safety_identifier set automatically. ${GRANT_RULES}`;
    }
    if (route.family === 'gemini') {
      return `Vertex AI Gemini generateContent broker (VX10) through a Google link (project_id+region). Body includes model, stream?, generationConfig.maxOutputTokens (1–64,000) and optional link (lnk_…) or payer (link|balance; balance as for Claude, in the operator's Vertex project: text and function declarations only, one text candidate, on the models in OPERATOR_MODELS). ${GRANT_RULES}`;
    }
  }
  if (route.handler === 'openai-moderation') {
    return 'Screen 1–32 texts (each ≤ 32,768 characters) with OpenAI\'s free omni-moderation-latest in devicebasedauth.org\'s own OpenAI organization (OA8; off with the operator payer, flag operator_payers). Body {input: string|string[], model?}. Answers {model, flagged, refused, threshold, results[{flagged, categories, category_scores}], cost_microdollars}: refused lists the categories scored ≥ threshold (0.8), and sexual/minors whenever flagged. Needs models:invoke; a device grant names openai/omni-moderation-latest, lists balance in limits.payers, and limits.spend_usd_per_month caps it. Charges moderation per call; 503 moderation_unavailable when OpenAI cannot screen. The text is not kept.';
  }
  if (route.handler === 'broker-realtime') {
    return 'Mint an ephemeral OpenAI Realtime client secret (VX10/OA11, TTL 10–120 s) through an OpenAI link with the realtime operation, injecting per-account OpenAI-Safety-Identifier. Device grants name openai-realtime/<model> and enforce max_output_tokens, payers, links, tools and spend. Charges broker_fee (D37).';
  }
  if (route.handler === 'broker-usage') {
    return 'Read Anthropic organization usage (?report=messages, default) or cost (?report=cost) through a live Anthropic link allowing the usage operation (VX10 spend rows). Query: starting_at (ISO UTC), ending_at?, bucket_width?, group_by?, limit? (1–31), page?, link?. Needs links:read; charges broker_fee (D37).';
  }
  if (route.handler === 'broker-azure-usage') {
    return 'Read Azure Cost Management actual cost (MonthToDate default, or Custom starting_at/ending_at) through a live Azure link with the management operation and subscription_id (VX10 spend rows, MS11 §16.3; needs Cost Management Reader). Query: starting_at?, ending_at?, granularity? (None|Daily), group_by? (up to 2), scope? (foundry|subscription), link?. Needs links:read; charges broker_fee (D37).';
  }
  if (route.handler === 'broker-follow-up') {
    if (route.method === 'GET') return 'Retrieve a background OpenAI response made through the broker in the last 30 days (VX10); ?stream=true&starting_after=N resumes events. Uses the original link and model grant (models:invoke, limits.links/payers/spend). Charges broker_fee (D37).';
    if (route.method === 'POST') return 'Cancel a background OpenAI response made through the broker in the last 30 days (VX10), using the original link and model grant. Charges broker_fee (D37).';
    return 'Delete a background OpenAI response at the vendor and forget its broker record (VX10), using the original link and model grant. Charges broker_fee (D37).';
  }
  if (route.handler === 'broker-session-create') {
    return 'Start a Claude Managed Agents session (VX10) through an Anthropic link with the agents operation: { agent, environment_id, title?, initial_events?, budget?, metadata?, link? }. Overrides, vault_ids and resources are refused. Device grants name claude-agents/agent_… and enforce spend/payers/links. Remembered 30 days; charges broker_fee (D37).';
  }
  if (route.handler === 'broker-session-read') {
    return route.events
      ? 'List events of a Managed Agents session started through the broker in the last 30 days (VX10): ?limit=1–1000, ?page=<token>. Uses the original link and agent grant. Charges broker_fee (D37).'
      : 'Read a Managed Agents session started through the broker in the last 30 days (VX10), using the original link and agent grant. Charges broker_fee (D37).';
  }
  return route.handler;
}
