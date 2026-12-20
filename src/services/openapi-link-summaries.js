/** Per-route provider-link docs (VX2/VX10), shared by OpenAPI and llms-full.txt. */
function linkSummary(route) {
  if (route.method === 'GET') return 'Read provider links (VX2): Google, Azure, Anthropic, OpenAI or an OIDC broker, with setup { issuer, subject, audience, alg, snippets }, status, monthly_cap_microdollars and spend_month { month, microdollars, calls, link_token, broker_fee }. The spend is DBA token and broker fees this UTC month; vendor usage is separate. A healthy link shows at_limit when its remaining cap cannot cover a call; a new UTC month restores it automatically. limit_reason distinguishes dba_fee_cap from a recently reported vendor_429 (rate/quota refusal, no inferred bill). GET /links lists items; GET /links/{id} reads one.';
  if (route.method === 'PATCH') return 'Change only this link\'s monthly DBA fee cap: { monthly_cap_microdollars } (1–1,000,000,000; null removes it). Needs recent sign-in; trust_change price. Preserves current spend and vendor health. Token and broker calls share the cap, checked atomically with charging; link_cap_reached (402) refuses without a charge. Vendor usage needs vendor-side limits. Agent browsers are refused.';
  if (route.method === 'DELETE') return 'Delete a provider link and stop token handouts and broker calls through it immediately. Remove its trust rule at the vendor too; already issued vendor tokens live until they expire.';
  if (route.path.endsWith('/verify')) return 'Verify a provider link: exchange a workload JWT for its exact subject, make a harmless vendor call, then probe a random subject (which must be refused). Free. Overbroad rules are refused; Google, Anthropic and OpenAI are probed weekly. Verification never resets the monthly DBA fee spend or cap. Selected lifecycle notices cost provider_event separately, even on a failed verification; event_cost_microdollars reports this fee.';
  if (route.path.endsWith('/call')) return 'Make one call with a Twilio or ElevenLabs link (B19 C5), which holds your sealed API secret: { operation: sms, input: { to, body } } or { operation: call, input: { to, say } } → { sid, status }; { operation: tts, input: { text, voice_id? } } → audio/mpeg. Input is checked first; then link_call is charged and counted in the link\'s monthly cap. 502 vendor_refused keeps the charge. The vendor bills its usage to you.';
  if (route.path.endsWith('/token')) return 'Get a short-lived vendor token for one operation this link allows: { operation } → { access_token, token_type, expires_in, provider, operation, link, cost_microdollars }. Needs a live link; cached for its lifetime. Charges link_token within the link\'s monthly DBA fee cap (link_cap_reached, 402). The cap is checked before exchange and again with the charge. A selected lifecycle notice adds provider_event to cost_microdollars, itemized as event_cost_microdollars; notification fees are outside the cap. D37-priced (503 prices_pending if d37_prices is off).';
  return 'Create a provider link: { provider: google|microsoft|anthropic|openai|oidc_broker|twilio|elevenlabs, name, kinds?, operations?, target, monthly_cap_microdollars? }. Your vendor trusts DBA\'s workload issuer for one exact subject; no stored vendor key. Returns setup snippets, then POST /links/{id}/verify. Needs recent sign-in; trust_change price. The optional cap is 1–1,000,000,000 microdollars of DBA token and broker fees each UTC month; absent/null: unlimited. Vendor usage is separate. Anthropic/OpenAI require their feature flags. oidc_broker: target { broker (a cloudflare-sts URL), scope (its profiles), ttl?, verify? }; the broker holds the vendor secret (flag oidc_broker_links). D37-priced (503 prices_pending if d37_prices is off).';
}

/** G6 directory syncs: Google on a workspace link, Entra on an Azure graph link (GET|PUT|DELETE /api/v1/<provider>/directory/{link}), GitHub on an organisation installation. */
function googleDirectorySummary(route) {
  if (route.method === 'GET') return 'Read a workspace link\'s Google Directory sync (G6, flag google_directory): admin, groups with member counts (never names), customer_id, status (off, live or stopped with stopped_reason), last and next sync times and last_error.';
  if (route.method === 'DELETE') return 'Stop a workspace link\'s Google Directory sync. Nothing more is written; the roster facts it wrote lapse within three days. Needs recent sign-in.';
  return 'Turn on a daily Google Directory sync on a live Google workspace link holding admin.directory.group.readonly and admin.directory.customer.readonly: { admin (a Groups Reader admin in the link\'s domains), groups (1–10 group emails or ids) }. Google is asked now, as that admin, for the customer id and each group. Each day the members (nested ones included) go into the Workspace customer\'s roster for group gates and require.google; leaving or suspension is written at once. Needs recent sign-in; trust_change price; each run is charged directory_sync plus directory_fact per fact written, and one the balance cannot pay stops the sync.';
}

function entraDirectorySummary(route) {
  if (route.method === 'GET') return 'Read an Azure graph link\'s Entra group sync (G6, flag entra_directory): groups with member counts (never names), tenant_id, status (off, live or stopped with stopped_reason), last and next sync times and last_error.';
  if (route.method === 'DELETE') return 'Stop an Azure graph link\'s Entra group sync. Nothing more is written; the roster facts it wrote lapse within three days. Needs recent sign-in.';
  return 'Turn on a daily Entra group sync on a live Azure link of kind graph whose app holds the GroupMember.Read.All application permission with admin consent: { groups (1–10 group object ids) }. Graph is asked now for each group. Each day the tenant\'s own users among the members (nested ones included; guests are skipped) go into the tenant\'s roster for group gates and require.entra; leaving or a disabled account is written at once. Needs recent sign-in; trust_change price; each run is charged directory_sync plus directory_fact per fact written, and one the balance cannot pay stops the sync.';
}

function githubDirectorySummary(route) {
  if (route.method === 'GET') return 'Read an organisation installation\'s GitHub membership reconcile (G6, GH7, flag github_directory): org_id, org_members and teams with member counts (never names), status (off, live or stopped with stopped_reason), last and next sync times and last_error. For an account that connected the installation.';
  if (route.method === 'DELETE') return 'Stop an installation\'s GitHub membership reconcile. Membership webhooks still arrive; the facts the reconcile wrote lapse within three days unless a webhook rewrites them. Needs recent sign-in.';
  return 'Turn on a daily GitHub membership reconcile on an organisation installation you connected whose App installation grants Members (read): { groups (0–10 team slugs) }. GitHub is asked now for each team. Each day DBA reads the organisation\'s members (owners as role admin) and the teams (child teams included) with a members:read installation token into the organisation\'s roster for group gates and require.github, repairing missed membership webhooks; someone gone from the organisation or a team is written out at once. One sync per installation, kept by the account that started it (409 directory_in_use for others). Needs recent sign-in; trust_change price; each run is charged directory_sync plus directory_fact per fact written, and one the balance cannot pay stops the sync.';
}

/** GH8 (spec/leaked-keys.md). */
const SECRET_SCANNING_SUMMARY = 'GitHub secret scanning partner reports (GH8, flag github_secret_scanning): a JSON array of { token, type, url, source } signed by GitHub (Github-Public-Key-Identifier/-Signature, ECDSA P-256). Leaked dbak_, dbae_ and dbag_ keys are revoked and their owners told; sibling keys are forwarded to their sites as leaked-keys+jwt notices (spec/leaked-keys.md). Answers [{ token_hash, token_type, label }] for each secret judged. Free (operator cost).';

/** GH5 §9.3 (Sigstore build-provenance attestation verification). */
const SIGSTORE_VERIFY_SUMMARY = 'Verify a GitHub Artifact Attestation Sigstore bundle (v0.2/v0.3, actions/attest-build-provenance) against a content sha256 and configured trusted Fulcio roots (SIGSTORE_TRUSTED_ROOTS): { bundle, sha256, repository? }. Checks the X.509 CA chain, DSSE PAE signature, Fulcio GitHub Actions OID extensions, in-toto/SLSA v1 subject digest, and cross-checks repository and commit between certificate and predicate. Answers { verified, summary, repository, sha, ref, workflow, ... } or { verified: false, code, error }. Stateless, offline and free.';

/** MS12 §12.4 (Microsoft Entra External MFA provider). */
const ENTRA_MFA_SUMMARIES = {
  'entra-mfa-discovery': 'OIDC discovery document for DBA\'s dedicated Microsoft Entra External MFA issuer (/entra-mfa, MS12 §12.4, flag entra_external_mfa). Free.',
  'entra-mfa-jwks': 'RS256 JWKS with X.509 x5c certificates for DBA\'s dedicated Microsoft Entra External MFA issuer (/entra-mfa, MS12 §12.4, flag entra_external_mfa). Separate from DBA\'s main and workload issuer keys. Free.',
  'entra-mfa-authorize': 'Microsoft Entra External MFA authorization endpoint (OIDC implicit + form_post, MS12 §12.4, flag entra_external_mfa): verifies Entra\'s signed id_token_hint against the tenant JWKS, resolves the linked DBA account for microsoft|<tid>|<oid> (never creates an account), and returns a short-lived emfa_ challenge ticket. Free.',
  'entra-mfa-complete': 'Complete a Microsoft Entra External MFA challenge (MS12 §12.4, flag entra_external_mfa) with an enrolled DBA device holding dba:approvals:answer (or a recently verified DBA session): mints an RS256 id_token (with x5c, amr ["hwk"]|["pop"], acr "possessionorinherence") and auto-submitting form_post HTML back to Entra. Charges login; agent browsers are refused.',
};

/** GO8/GO9 §12.1–§12.2 (Google Workspace HTTP-runtime add-on, link previews and Workspace Studio steps). */
const WORKSPACE_ADDON_SUMMARIES = {
  'workspace-addon-manifest': 'Google Workspace HTTP-runtime add-on deployment manifest (GO8/GO9 §12.1–§12.2, flag google_workspace_addon): Gmail, Calendar, Drive, Docs, Sheets, Slides, Chat, link previews for hashbin.org and cronly.org, and Workspace Studio workflow actions/triggers. Free.',
  'workspace-addon-event': 'Google Workspace HTTP-runtime add-on callback (GO8/GO9 §12.1–§12.2, flag google_workspace_addon): verifies Google-signed system and user ID tokens against Google JWKS, maps google|accounts.google.com|<sub> to an existing linked DBA account (never creates an account), and returns Card v2 (Gmail, Calendar, Drive/Docs/Sheets/Slides, link previews, or link-account prompt) or Workspace Studio workflowAction output variables. With google_chat_app, /subetha subscribe <topic> in a space binds it to the account, and that account\'s own plain messages to the app there are queued as google.event (chat.message) site events on its DBA events topic (provider_event, only when the owner chose google.event). Approvals stay on devicebasedauth.org. Free otherwise.',
};

/** GO6 §10.1: subetha's Google Chat app mode (services/google-chat-app.js). */
const CHAT_APP_SUMMARIES = {
  'google-chat-app-send': 'Post one message into a Google Chat space as the devicebasedauth.org Chat app (GO6 §10.1, flag google_chat_app): { text?, cardsV2? (up to 2), thread? { threadKey } }; Chat mentions in text are neutralised. The space must be bound to this account by /subetha subscribe in it (404 chat_space_not_bound); a device grant\'s resources name exact space ids. When Google says the app left the space the binding is dropped (409 chat_app_not_in_space). Charges provider_proxy on success only.',
  'google-chat-app-spaces': route => {
    if (route.method === 'DELETE') return 'Unbind a Google Chat space from this account (signed-in owner, recent sign-in); the app then no longer posts there for this account.';
    return 'The Google Chat spaces bound to this account by /subetha subscribe (GO6 §10.1, flag google_chat_app): { spaces: [{ id, space, name, kind, bound_at }] }.';
  },
};

/** Docs problem reports (todo/interactive_docs.md §5.7). */
const docsFeedbackSummary = route => route.method === 'POST'
  ? 'An opt-in docs problem report from the example runner: { example (an example id), step?, error_code?, kit?, note? (at most 500 characters) }, nothing else. Free; at most 5 a day from one address and 200 a day in all; kept 90 days; no address is stored.'
  : 'Docs problem reports, newest first, 100 a page (?cursor= the next_cursor). Operator account only.';

/** Gateway connector /mcp/all (VX8, OA4). */
const GATEWAY_SUMMARY = 'The gateway connector (VX8, OA4): one Streamable HTTP MCP endpoint for hashbin, cronly and subetha. Tools are the sites\' own, flat (hashbin_balance, cronly_run_job, subetha_publish…) plus explain_setup, joined_balances and quote_plan. Supports MCP Tasks (2025-11-25) for long site calls: pass params.task on tools/call for an immediate taskId (up to 240 s site timeout, 15 min TTL) and poll via tasks/get, tasks/result, tasks/list (read price) or abort via tasks/cancel (free); tasks end when the connector is revoked. Also exposes MCP Events (server/discover, events/list, events/subscribe with Standard Webhooks challenge/echo and sealed whsec_ secret, events/refresh, events/unsubscribe; subscriptions cancel when the connector is revoked). Authenticate with an access token for resource /mcp/all or an agent key (dbag_). A site tool costs gateway_call; tools/list, explain_setup, task reads and event discovery cost a read; events/subscribe costs trust_change; events/refresh costs renew. Missing scopes return 403 MCP step-up for OAuth clients or a tool error for agent keys. D37 price.';

/** Provider-link, directory and vendor-endpoint summaries, keyed by route handler name. */
export const LINK_SUMMARIES = {
  links: linkSummary,
  'google-directory': googleDirectorySummary,
  'entra-directory': entraDirectorySummary,
  'github-directory': githubDirectorySummary,
  'github-secret-scanning': SECRET_SCANNING_SUMMARY,
  'github-attestation-verify': SIGSTORE_VERIFY_SUMMARY,
  ...ENTRA_MFA_SUMMARIES,
  ...WORKSPACE_ADDON_SUMMARIES,
  ...CHAT_APP_SUMMARIES,
  'docs-feedback': docsFeedbackSummary,
  gateway: GATEWAY_SUMMARY,
};
