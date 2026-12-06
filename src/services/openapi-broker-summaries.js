/** Per-route model-broker docs (VX10), shared by OpenAPI and llms-full.txt. */
const GRANT_RULES = 'Needs models:invoke; device grants restrict resources (<family>/<model>), limits.spend_usd_per_month (402 credential_budget_reached), limits.max_output_tokens (403 output_limit_exceeded), limits.payers (403 payer_not_granted), limits.links (403 link_not_granted; auto-selects a single permitted link) and limits.tools (403 tools_not_granted when absent; sessions/API keys allow client functions and require DBA-Allow-Server-Tools for server tools). Remote MCP, containers and unknown tool types fail closed (400 tools_not_allowed). Charges broker_fee (D37).';

export function brokerSummary(route) {
  if (route.handler === 'broker') {
    if (route.family === 'claude') {
      return `Claude Messages API broker (VX10) through Claude Linked billing (payer linked, flag anthropic_linked_billing, AN7), an Anthropic, Google Vertex (project_id+region) or Azure Foundry (foundry_resource) link, or operator-paid balance. Body is Anthropic Messages plus optional link (lnk_…) or payer (linked|link|balance); max_tokens 1–64,000; streams when stream is true; returns DBA-Payer, DBA-Link or DBA-Linked-Billing, DBA-Cost-Microdollars. payer linked bills the user's connected Claude organization while running in DBA's operator org (refuses billable code_execution and accounts with require_zdr). payer balance (flag operator_payers, off until the operator registrations) is operator-paid: text, tool and thinking content only on the models priced in OPERATOR_MODELS; broker_fee plus a hold of the most the call can cost, then ceil(1.64 × list cost) + operator_tokens for the reported usage (DBA-Token-Cost-Microdollars; a stream returns DBA-Hold-Microdollars and settles when it ends). Never used unless the call names it or a device grant lists it in limits.payers (tried in that order when no live link can pay). ${GRANT_RULES}`;
    }
    if (route.family === 'openai') {
      return `OpenAI Responses API broker (VX10) through an OpenAI or Azure Foundry link. Body is OpenAI Responses plus optional link (lnk_…) or payer (link|balance; balance as for Claude: text and function/custom tools only, default prompt caching, no service_tier, on the models in OPERATOR_MODELS); max_output_tokens 1–64,000; store forced false (true only for background: true, not streamed); per-account safety_identifier set automatically. ${GRANT_RULES}`;
    }
    if (route.family === 'gemini') {
      return `Vertex AI Gemini generateContent broker (VX10) through a Google link (project_id+region). Body includes model, stream?, generationConfig.maxOutputTokens (1–64,000) and optional link (lnk_…) or payer (link|balance; balance as for Claude, in the operator's Vertex project: text and function declarations only, one text candidate, on the models in OPERATOR_MODELS). ${GRANT_RULES}`;
    }
  }
  if (route.handler === 'claude-linked-billing') {
    if (route.method === 'GET') return 'Read this account\'s Claude Linked billing status (AN7, flag anthropic_linked_billing): connection status (not_connected|live|needs_attention), user_profile_id, connection_id, organization_id, require_zdr, monthly DBA broker-fee spend and disclosure. Never returns the refresh token.';
    if (route.path.endsWith('/start')) return 'Start connecting a Claude organization for Linked billing (AN7, flag anthropic_linked_billing): ensures a user profile (uprof_…), sends a WIF-authenticated PAR with billing:attribution offline_access + PKCE, and returns authorize_url and state. Needs recent sign-in; refuses accounts with require_zdr.';
    if (route.path.endsWith('/finish')) return 'Finish connecting Claude Linked billing with { state, code, iss } (iss must be https://identity.anthropic.com/users): exchanges the code via WIF client assertion, seals the refresh token, stores the connection (ocon_…), links the Claude organization identity when returned, and schedules daily health checks. Needs recent sign-in; charges trust_change (D37).';
    if (route.path.endsWith('/check')) return 'Run an on-demand health check of the account\'s Claude Linked billing connection against Anthropic; transitions revoked connections to needs_attention and emits anthropic.link_failed when enabled.';
    return 'Disconnect Claude Linked billing, revoking the refresh token at Anthropic (best effort) and deleting the sealed record. Needs recent sign-in.';
  }
  if (route.handler === 'openai-moderation') {
    return 'Screen 1–32 texts (each ≤ 32,768 characters) with OpenAI\'s free omni-moderation-latest in devicebasedauth.org\'s own OpenAI organization (OA8; off with the operator payer, flag operator_payers). Body {input: string|string[], model?}. Answers {model, flagged, refused, threshold, results[{flagged, categories, category_scores}], cost_microdollars}: refused lists the categories scored ≥ threshold (0.8), and sexual/minors whenever flagged. Needs models:invoke; a device grant names openai/omni-moderation-latest, lists balance in limits.payers, and limits.spend_usd_per_month caps it. Charges moderation per call; 503 moderation_unavailable when OpenAI cannot screen. The text is not kept.';
  }
  if (route.handler === 'openai-webhooks') {
    if (route.method === 'GET') return 'List OpenAI project webhook endpoints through a live OpenAI link allowing the webhooks operation (VX4(b), OA9 §12.1, flag openai_wif). Never returns signing secrets. Needs links:read; charges broker_fee (D37).';
    if (route.method === 'DELETE') return 'Delete an OpenAI project webhook endpoint through a live OpenAI link (VX4(b), OA9 §12.1, flag openai_wif). Needs recent sign-in; charges broker_fee (D37). Agent browsers are refused.';
    return 'Register an OpenAI project webhook endpoint (POST /v1/webhook_endpoints) through a live OpenAI link allowing webhooks (VX4(b), OA9 §12.1, flag openai_wif): { link?, name, url, events[], subetha?: { secret_url, authorization } }. When subetha is given, the returned Standard Webhooks secret is handed straight to SubEtha write-only (rolled back on failure) and never echoed in the response; otherwise it is returned once with Cache-Control: no-store. Needs recent sign-in; charges trust_change (D37). Agent browsers are refused.';
  }
  if (route.handler === 'broker-realtime') {
    return 'Mint an ephemeral OpenAI Realtime client secret (VX10/OA11, TTL 10–120 s) through an OpenAI link with the realtime operation, injecting per-account OpenAI-Safety-Identifier. Device grants name openai-realtime/<model> and enforce max_output_tokens, payers, links, tools and spend. Charges broker_fee (D37).';
  }
  if (route.handler === 'openai-audio') {
    return 'Transcribe audio (multipart/form-data, ≤ 10 MiB, gpt-4o-transcribe / gpt-4o-mini-transcribe / gpt-transcribe / whisper-1) through an OpenAI link with the audio operation or an Azure Foundry link (VX10/OA8 §11.4), injecting per-account OpenAI-Safety-Identifier. Neither audio nor transcripts are stored. Device grants name openai-audio/<model>; charges broker_fee (D37).';
  }
  if (route.handler === 'broker-batches') {
    const isOpenai = route.family === 'openai-batches';
    const label = isOpenai ? 'OpenAI Batch API (OA8 §11.4, OpenAI batches link or Azure Foundry link)' : 'Anthropic Message Batches API (AN8, Anthropic batches link)';
    if (route.method === 'GET' && !route.path.includes(':id')) return `List batches via ${label}. Needs models:invoke (device grants: ${route.family}/*); charges broker_fee (D37).`;
    if (route.method === 'GET') return `Retrieve one batch via ${label}. Needs models:invoke (device grants: ${route.family}/*); charges broker_fee (D37).`;
    if (route.path.endsWith('/cancel')) return `Cancel an in-progress batch via ${label}. Needs models:invoke (device grants: ${route.family}/*); charges broker_fee (D37).`;
    return isOpenai
      ? `Create a batch job via ${label}: { link?, input_file_id, endpoint (/v1/responses|/v1/chat/completions|/v1/embeddings), completion_window? ("24h"), metadata? }. Device grants name openai-batches/<endpoint>; charges broker_fee (D37).`
      : `Create a message batch via ${label}: { link?, requests: [{ custom_id, params: { model, max_tokens, messages, ... } }] } (1–1000 items; mcp_servers/container/metadata refused). Device grants name claude-batches/<model> and enforce max_output_tokens, links and spend; charges broker_fee (D37).`;
  }
  if (route.handler === 'openai-vector-stores') {
    if (route.path.endsWith('/files/:file_id')) return 'Detach a vector-store file (OA8; OpenAI/Foundry link; DBA-ZDR-Eligible: false; grant openai-vector-stores/<id>; broker_fee).';
    if (route.path.endsWith('/files') && route.method === 'POST') return 'Attach file_id or upload+sync inline content to a vector store (OA8; acknowledge_non_zdr: true; DBA-ZDR-Eligible: false; grant openai-vector-stores/<id>; broker_fee).';
    if (route.path.endsWith('/files')) return 'List files in an OpenAI vector store (OA8; DBA-ZDR-Eligible: false; grant openai-vector-stores/<id>; broker_fee).';
    if (route.path.includes(':id') && route.method === 'DELETE') return 'Delete an OpenAI vector store (OA8; DBA-ZDR-Eligible: false; grant openai-vector-stores/<id>; broker_fee).';
    if (route.path.includes(':id')) return 'Retrieve an OpenAI vector store (OA8; DBA-ZDR-Eligible: false; grant openai-vector-stores/<id>; broker_fee).';
    if (route.method === 'POST') return 'Create an OpenAI vector store (OA8; acknowledge_non_zdr: true; DBA-ZDR-Eligible: false; grant openai-vector-stores/new; broker_fee).';
    return 'List OpenAI vector stores (OA8; DBA-ZDR-Eligible: false; grant openai-vector-stores/*; broker_fee).';
  }
  if (route.handler === 'claude-files') {
    if (route.path.endsWith('/content')) return 'Download a Claude Files API file (≤ 10 MiB, DBA-Content-SHA256; AN11; Anthropic files link; grant claude-files/<id>; broker_fee).';
    if (route.path.includes(':id') && route.method === 'DELETE') return 'Delete a Claude Files API file (AN11; Anthropic files link; grant claude-files/<id>; broker_fee).';
    if (route.path.includes(':id')) return 'Retrieve Claude Files API metadata (AN11; Anthropic files link; grant claude-files/<id>; broker_fee).';
    return 'List Claude Files API files (AN11; Anthropic files link; grant claude-files/*; broker_fee).';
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
