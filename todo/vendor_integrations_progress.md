# Vendor integrations: progress log

Progress on [vendor_integrations.md](vendor_integrations.md) (STATUS B17), newest last, with the
decisions made while building (change them there if they turn out wrong).

Earlier entries: [2026-11-29](vendor_integrations_progress_2026-11-29.md) (wave 0 and start of wave 1), [2026-11-30](vendor_integrations_progress_2026-11-30.md) (wave 1 in DBA), [2026-12-01](vendor_integrations_progress_2026-12-01.md) (wave-0 proof, D37, link caps/events, VX10 site features).

- **2026-12-02, Apps Script ID tokens on the workload exchange (VX5, GO9).** A `google` trust
  policy accepts `match: { apps_script_client_id, subject }` as an alternative to service-account
  matching, pinning both Google's token audience (and `azp`, if present) and the effective user's
  immutable `sub`. The adapter supplies the expected audience to the shared verifier; the shared
  exchange, bearer record, fee and revocation path are unchanged. The resulting `wl.google` names
  the script client and user. For jti-less ID tokens, replay keys separate script audiences while
  preserving existing service-account/GitHub keys across deployment. Multiple audiences, mixed
  policies, other presenters/users/scripts and expired tokens are refused before charging.
  `google_apps_script_workloads` defaults off in production until the real Google check in
  `docs/ops/live-checks.md` §2.6 (on locally); disabling it stops creation and exchange, leaving
  service accounts available. Integration tests verify fees, existing cost bounds, revocation,
  no-jti replay and cross-script isolation. **Next:** the Apps Script `DBA.fetch` library with
  token caching and a CI-executed example, then the live check; no operator registration needed.

- **2026-12-02, Apps Script `DBA.fetch` source and executable notification (GO9, VX5/VX14).**
  `packages/apps-script/` has the library source, manifest and setup notes. `fetch(url, options)`
  adds the bearer exchange to UrlFetchApp, taking `dba: { policy }` and deriving the audience from
  an exact HTTPS sibling hostname. It supplies Authorization, disables redirects, requires HTTPS
  certificate validation and never retries site writes. A user lock serializes exchanges;
  UserProperties keeps the short-lived result (CacheService can evict early), keyed by caller
  script id, effective user's sub, client id, policy and site, because library properties are
  shared across including scripts. The raw Google ID token is not saved. Strict replay protection
  is preserved: after DBA-token expiry, an unchanged Google token raises `google_token_reused`
  until Google replaces it. This limits frequent triggers and cross-site calls; the live check
  must settle its suitability before the production flag defaults on. The service shim executes
  the actual library and `docs/samples/apps-script.js`; `joined-apps-script.mjs`, in
  `npm run test:joined`, proves two Subetha notifications with one paid exchange, topic isolation
  and policy revocation after the real verifier's status cache expires. Cost-count tests include
  day/month rollover within the existing workload_exchange counts. The root suite passes 1,346
  tests; lint and file sizes pass. **CI dependency:** the previously pinned Subetha build failed
  because `docs/transforms.md` was missing from its navigation; owner-approved Subetha `3997251`
  adds it (build, 28 site tests and its CI pass), and DBA now pins that full revision, also
  including the prior ingest-type fix. **Left:** live Apps Script execution and ID-token refresh
  checks, then a published, versioned library script id; production remains flagged off.

- **2026-12-02, joined CI pins caught up with the existing scenarios (VX14).** Once the Subetha
  docs build was repaired, CI reached an older Hashbin pin with no provenance route (404); its
  Cronly pin also predated the webhook-finished sessions scenario. The pins now match the clean,
  published revisions used by the passing local four-Worker suite: Hashbin `305b231` (provenance
  and automatic publish steps), Cronly `c3dac88` (agent_session result mode), Subetha `3997251`
  (ingest type tags and docs navigation fix). The local-stack runbook now says to update pins in
  the same change as a scenario that requires newer sibling features.

- **2026-12-02, signed fake MCP clients (VX14/VX6).** The reusable client driver accepts a
  disposable RS256 assertion signer and advertises its same-host JWKS in its CIMD document. Code
  redemption, refresh and authenticated replay each sign a fresh assertion for the discovered
  token endpoint. Tests run ChatGPT's key-bound stable refresh against all three sibling resources:
  a copied refresh token without the signing key is refused, while an authenticated refresh
  succeeds with the same refresh token and a working connector access token. The public-client
  profiles and their existing rotation/replay checks remain covered. **Next:** use the signer on
  the real four-Worker stack and run every known-client profile there.

- **2026-12-02, consistent ChatGPT refresh on DBA MCP (VX6).** Expanding the joined-client
  proof exposed that `/mcp` always rotated refresh tokens even for ChatGPT, while sibling
  connectors and the gateway honored its registered stable policy. DBA's own MCP refresh now
  uses that same policy, retaining the signed token and its client-key binding for stable
  clients. The account operation still validates its digest and client, bills each refresh and
  checks revocation; other clients still rotate with reuse detection. Regression coverage
  refreshes twice with signed assertions, refuses a copied token without the key, uses both
  replacement access tokens on `/mcp`, and confirms revocation stops refresh. Existing refresh
  cost bounds are unchanged.

- **2026-12-02, all known clients on the joined stack (VX14/VX6/VX8).** The real four-Worker
  proof now runs Claude, Claude Code, ChatGPT, Codex, Antigravity, Gemini CLI and DBA CLI profiles
  through their CIMD or loopback DCR registration, sibling consent and gateway calls. Each
  refreshes all three sibling resources, the gateway and DBA MCP, then uses every replacement
  token. ChatGPT signs fresh RS256 client assertions on redemption and refresh; a copied refresh
  token without its key is refused. Other profiles' old rotated refresh tokens end the shared
  connector, including gateway refresh. The fake-vendor server hosts all known CIMD documents
  and the public JWKS, retains the disposable private key, and signs only for the local token
  endpoint when given the launch's runner secret; the scenario checks unauthenticated signing
  is refused. Saved local contexts can rerun the proof against that same signer. This closes the
  signed-ChatGPT fake gap recorded on 2026-12-01, without claiming live vendor validation.
  Validation: the full four-Worker suite, 1,348 unit/integration/conformance tests, lint and file
  sizes pass; vendor registrations and hosted-client live checks remain open.

- **2026-12-02, plugin format validation (VX8).** Claude Code 2.1.326's native validator finds
  the gateway and all five skills. Its initial directory warnings (missing privacy URL and icon)
  are fixed with `privacyPolicyUrl` and a deterministic 512px, two-color PNG (33 KiB); the strict
  JSON check now has no manifest warnings or directory findings. The OpenAI build initially
  violated the canonical Agent Plugins 1.0.0 schemas: `skills` and `mcpServers` are not manifest
  members (both paths are conventional), and `mcp.json` requires its own matching `$schema`.
  The generator now emits compliant files. Unmodified versioned schemas, with their URLs and
  checksums, are pinned in `test-utils/schemas/`; the normal unit suite validates the generated
  build and refuses the old forms without network access. **Left:** Microsoft Agents Toolkit
  validation, Gemini CLI install, live host OAuth/tool checks and publication; a format pass
  does not claim any of those.

- **2026-12-02, Microsoft schemas and native host checks (VX8/VX14).** The three Microsoft
  package manifests pass the published Teams 1.30, declarative-agent 1.6 and plugin 2.4 schemas.
  Their unchanged values are now offline fixtures (the Teams schema's top-level maps are split
  to respect the data limit); normal tests compile them as draft-04 and check package references.
  The generator explicitly opts into dynamic MCP tool discovery (`functions: []`, runtime
  `run_for_functions: ["*"]`), which Microsoft's host guidance requires but its schema permits
  omitting. Gemini CLI 0.72.0 installs and enables the Google build and discovers the context,
  gateway and all five skills. `npm run test:plugin-hosts` now repeats both that install/list
  proof and Claude Code 2.1.326's strict validation in disposable profiles with no host credentials
  or model calls; CI installs both pinned CLIs and runs it. **Left:** Agents Toolkit validation,
  real OAuth/tool calls from each host (including Antigravity), OAuth registration for the
  Microsoft package, and publication/listings.

- **2026-12-02, native Microsoft manifest validation in CI (VX8/VX14, MS7).** Agents Toolkit
  1.1.19's `atk validate --manifest-file` follows the generated Teams → declarative-agent → MCP
  action files and passes. `test:plugin-hosts` repeats it with telemetry disabled and a disposable
  HOME and stripped environment, then proves an invalid action URL is refused by the native
  validator. CI pins the CLI beside Claude and Gemini, with no Microsoft sign-in or model calls.
  The success diagnostic says “validation rules,” but source inspection confirms this mode is
  local manifest/schema validation, not Partner Center's authenticated package rules or test
  cases. The plugin README and live-check runbook now distinguish those. **Left:** authenticated
  package validation, Microsoft OAuth registration, all hosts' live OAuth/tool checks and listings.

- **2026-12-02, Microsoft agent-scoped skills (VX8, MS7).** The Microsoft build now includes
  the same five `SKILL.md` files as the other hosts, referenced by the declarative agent's
  `agent_skills` after upgrading its manifest to schema 1.9. Microsoft's app-level `agentSkills`
  is for skills exposed outside the agent in Copilot Chat; these skills need the agent's MCP
  action, so the plans now name the scoped property precisely. The agent keeps setup instructions
  and tells the host to load the matching skill for other workflows. Generation refuses more
  than eight skills, instruction bodies of 20,000 characters or more and unsafe directory names;
  drift tests check every copied byte and reference. The unchanged official 1.9 schema replaces
  the pinned 1.6 fixture. Native validation now also proves a skill without a description is
  refused. **Left:** authenticated package rules, OAuth registration and live Copilot workflows.

- **2026-12-02, reproducible plugin review archives (VX8).** `npm run package:plugins` builds
  one ZIP per host and Power Platform connector from the shared generator, including hidden
  Claude manifests and Microsoft's skills and icons at their referenced paths. Sorted paths,
  fixed timestamps and permissions, plus a SHA-256 inventory of archives and members, make the
  review snapshot reproducible with the same Node/zlib version. Only generator outputs are
  included, so unrelated checkout files cannot enter the archives. Artifacts stay in ignored
  `build-reports/plugins/<version>/`; the inventory names pending live/vendor checks and the
  Microsoft OAuth placeholder. **Left:** the common directory review cases and account/video
  handoff, followed by the existing live checks and vendor registrations before listing.

- **2026-12-02, shared directory review kit (VX8/VX14).** The package command now includes
  five positive and three negative workflows, checked against the actual gateway tool schemas,
  plus a handoff for a dedicated funded reviewer account, private fixtures, a video and cleanup.
  Source legal/support URLs are copied into the review metadata. The read-only cases stay
  read-only; the notification case requires an estimate and approval before delivery with a
  $0.01 ceiling (gateway/read fees separate). Negative cases cover missing scope, unconnected
  sites and revocation. An editable evidence template starts all eight cases as `not_run` for
  each host; the original cases and instructions are checksummed separately. CI uploads the
  bundles only after native host checks, retained for 14 days; the handoff also requires the
  same run's other jobs to pass. No account, deposit, video, live result or submission is
  fabricated by packaging. **Left:** owner/vendor account setup, video and actual live review
  results; Microsoft OAuth registration and authenticated package rules; publication/listings.

- **2026-12-02, broker output limits (VX10).** Device grants can carry
  `limits.max_output_tokens` (1–64,000), validated and returned as an audience caveat by all three
  verifiers and online authorization. The broker checks Claude's `max_tokens`, OpenAI's
  `max_output_tokens` and Gemini's `generationConfig.maxOutputTokens` before any fee, link exchange
  or model request; an excess is a free 403 `output_limit_exceeded`. Only grants permitting the
  requested output contribute a spending allowance, so a short-answer grant with unlimited spend
  cannot fund a long answer allowed by a different, budgeted grant. Dashboard-device grants obey
  the same cap. Background-response reads and Managed Agents session operations have no requested
  model-output count; this limit does not control an agent's internal calls. Older verifiers fail
  closed on the new field. Server tools remain off; tool permissions and payer restrictions are
  still separate VX10 work, and operator payers still wait on registrations.

- **2026-12-02, broker payer and link restrictions (VX10).** Device grants can now carry
  `limits.payers` (1–3 distinct values from `linked`, `link`, `balance` in preference order) and
  `limits.links` (1–16 distinct `lnk_…` ids), validated and returned as audience caveats by all
  three verifiers and online authorization (split into `model-limits.js` / `model_limits.py` to
  keep `grants.js` and `grants.py` well under their 32 KiB limit). Before charging or exchanging a
  token, the broker checks `payers` (403 `payer_not_granted` when no matching grant permits an
  available payer) and `links` (403 `link_not_granted` for an unpermitted link on model calls,
  background-response follow-ups and Managed Agents sessions). When a grant pins `links` and the
  caller omits `link`, `chooseLink` restricts candidates to permitted links — auto-selecting when
  exactly one permitted live link serves the family and never leaking unpermitted link ids in
  `link_required`. Monthly spend caps are computed strictly from grants matching the chosen link
  so one complete matching grant governs model, output, payer, link and spend without adding DO
  requests. The grant builder adds `Model payers` and `Pinned provider links`. **Next:** per-grant
  `limits.tools` allow-lists for client function tools and named server tools; operator payers
  still wait on registrations.

- **2026-12-02, broker tool permissions (VX10).** Device grants can now carry `limits.tools`
  (1–64 distinct entries from `function`, `function:<name>`, or the five named server tools
  `web_search`, `web_fetch`, `code_execution`, `file_search`, `image_generation`), validated and
  returned as an audience caveat by all three verifiers and online authorization. `broker-tools.js`
  classifies tools and `tool_choice`/`toolConfig` across Claude, OpenAI and Gemini before any
  charge or link exchange, failing closed (400 `tools_not_allowed`) on remote MCP, containers and
  unknown tool types. Device grants still deny all tools when `limits.tools` is absent (403
  `tools_not_granted`), and one complete matching grant governs model, output, payer, link, tools
  and monthly spend. Unrestricted `models:invoke` callers (sessions, API keys, and `dba:session`
  grants without `limits.tools`) may pass client function tools by default and opt into named
  server tools explicitly via `DBA-Allow-Server-Tools` (which can never widen a device grant). The
  grant builder adds `Allowed model tools`. **Next:** unblocked Wave 1/3 items (VX8/VX9 recipes &
  skill publishing, VX4/OA4 MCP Events, VX12 enhance/import helpers); operator payers still wait on
  vendor registrations.

- **2026-12-02, shared skill publisher for Anthropic and OpenAI (VX8).** Added
  `scripts/publish-skills.mjs --provider anthropic|openai` (`npm run publish:skills`) reading the
  single source of truth in `packages/plugin/skills/*/SKILL.md` via `readPluginSource`. Validates
  each skill's front matter and size bounds, supports `--dry-run`, `--skill <name>`, `--update
  <skill_id>`, `--base-url` and `--json`. Anthropic uploads multipart `files[]` with `display_title`
  and `anthropic-beta: skills-2025-10-02` (API key or `DBA_SKILL_TOKEN` Bearer); OpenAI uploads a
  deterministic ZIP built with `zipFiles` from `scripts/plugin-archives.mjs`. Unit tests in
  `scripts/publish-skills.test.js` verify both providers, dry-runs, version updates, error surfaces
  and every checked-in skill without network calls. **Next:** VX12 enhance skill and porting
  checker, then VX9 remaining hosted-agent recipes and policy presets.

- **2026-12-02, shared enhance skill and porting checker (VX12/VX8).** Added
  `packages/plugin/skills/enhance-for-hashbin/SKILL.md` (sixth shared skill across all four plugin
  builds, inside Microsoft's 8-skill limit) covering the unified porting table for Claude artifacts
  (`window.storage`/`window.claude`), ChatGPT/MCP Apps (`window.openai.*`/`ui/*`), and Google AI
  Studio / Gemini Canvas (`GEMINI_API_KEY`/`GoogleGenAI`), provenance attachment and reverse mode.
  Added `packages/cli/enhance.js` and `dba enhance-check [--strict] [--json] <file...>` to scan
  local HTML/JS files against that same table: embedded Anthropic, OpenAI, Google, GitHub and DBA
  secrets fail with errors (redacted, never echoed), and host-specific runtime calls report porting
  replacements. Rebuilt all four plugin builds and checked schemas and archives. **Next:** VX9
  remaining hosted-agent recipes and gateway policy presets.

- **2026-12-02, remaining hosted-agent recipes and gateway policy presets (VX9).** Extended
  `GET /api/v1/gateway/policy` with `host=foundry` (`allowed_tools` + `require_approval` split) and
  `host=adk` (`tool_filter` read-only default + `write_tools`/`destructive_tools` lists), generated
  from the gateway tool annotations beside `managed-agents`, `responses` and `codex`. Expanded
  `frontend/docs/agents.html` with recipes for OpenAI Responses API remote MCP, Microsoft Foundry
  Agent Service + Azure Key Vault, Google ADK `McpToolset`, and AppSheet webhooks. **Next:**
  remaining Wave 2/3 items as vendor registrations (D23, D26, D29, D32, D35) and live checks land.

- **2026-12-02, OpenAI Realtime secrets and Anthropic usage reads on links (VX10/OA11/AN §11.2).**
  Added `POST /api/v1/openai/realtime/client_secrets` (family `openai-realtime`, OpenAI link
  operation `realtime`, TTL 10–120 s, per-account `OpenAI-Safety-Identifier` header, enforcing
  `openai-realtime/<model>` grants plus `max_output_tokens` including `"inf"`, `payers`, `links`,
  `tools` and monthly spend) and `GET /api/v1/claude/usage` (family `claude-usage`, Anthropic link
  operation `usage`, `links:read`, supporting `report=messages|cost` with validated ISO UTC and
  `group_by` parameters). Both share the `broker_fee` (20 µ$, D37) path and pass DO request and
  row-write bounds in `src/broker-extras.test.js`. **Next:** Looker Studio community connector
  package (`VX8/GO9`) and Firebase Identity Platform OIDC CI sample (`GO11`).

- **2026-12-02, Looker Studio community connector source (VX8/GO9).** Added
  `packages/looker-studio/` (`appsscript.json`, `connector.js`, `connector.test.js`, `README.md`)
  implementing the Looker Studio OAuth2 Community Connector contract against DBA's `looker-studio`
  registered-client preset (secrets in Script Properties, tight `urlFetchWhitelist`, no redirects,
  HTTPS certificate validation). Exposes three datasets (`dba_spend`, `cronly_runs`,
  `subetha_topics`) with date-range and prefix filtering and clear 401/402 user errors, verified in
  CI by executing the real Apps Script source under a Looker Studio/OAuth2 shim. Live deployment
  and gallery listing remain owner steps. **Next:** Firebase Identity Platform OIDC CI sample
  (`GO11`).

- **2026-12-02, Firebase Identity Platform confidential OIDC support and CI sample (VX6/GO11).**
  Added the `firebase` redirect preset (`https://<project-id>.firebaseapp.com/__/auth/handler` and
  `*.web.app/__/auth/handler`) to `src/auth/client-presets.js` and the dashboard Registered clients
  page. Owner-registered confidential clients now embed their `owner` in the signed `dbamcp_` client
  id (anonymous `/oauth/register` never does); when asked for OIDC scopes (`openid`/`profile`/`device`)
  with no MCP `resource`, `/oauth/authorize` and `/oauth/token` run the OIDC sign-in code flow (with
  optional PKCE S256 when authenticated by `client_secret`, enforcing PKCE whenever sent, billing
  `login` 15 µ$ to the client owner, and serving `/oauth/userinfo`), and `frontend/js/authorize.js`
  renders the OIDC sign-in consent screen. Added unit tests in `src/oauth-clients.test.js` and the
  CI-executed sample `docs/samples/firebase-oidc.mjs` in `scripts/run-samples.mjs`. **Next:** OA4
  MCP Events foundation on the `/mcp/all` gateway.

- **2026-12-02, MCP Events foundation on `/mcp/all` (VX4(c)/OA4).** Added `src/services/mcp-events.js`,
  `src/durable-objects/account/mcp-events.js`, `src/api/gateway-events.js` and `src/gateway-events.test.js`.
  The `/mcp/all` gateway now advertises `capabilities.events` (`{ subscribe: true, refresh: true }`) in
  `initialize`, exposes `server/discover` and `events/list` listing the J7 event types readable by the
  connector's grants (marked `untrustedData: true`), and implements `events/subscribe` (`trust_change`
  100 µ$, up to 8 active subscriptions per connector, public HTTPS callback URL blocklist with OpenAI
  host pinning for ChatGPT's client, Standard Webhooks signed challenge/echo exchange with
  `X-MCP-Subscription-Id`, AES-GCM sealed write-only `whsec_` secrets), `events/refresh` (`renew` 25 µ$)
  and `events/unsubscribe` (free). `deliverMcpEvent` formats bounded ≤ 256 KiB untrusted-data envelopes
  (truncating oversize payloads to a tool reference). Connector revocation cancels its subscriptions
  atomically and AccountDO's alarm prunes expired ones. Subetha outbound fan-out wiring remains on the
  Subetha side. **Next:** OA3 Codex / workspace admin guide and `dba openai usage` / remaining unblocked
  Wave 3 polish.

- **2026-12-02, Codex CLI, `AGENTS.md` snippet and workspace admin guide (VX8/OA3).** Expanded
  `frontend/docs/agents.html` with `#codex-cli` (`codex mcp add`, `codex mcp login`, `config.toml`
  with `enabled_tools`, and direct single-site MCP URLs), `#agents-md` (copy-paste repo snippet),
  and `#workspace-admin` (ChatGPT/Codex workspace RBAC, per-tool toggles, frozen tool-list
  republishing, verified domains, GitHub plugin import and MCP Events revocation cleanup). **Next:**
  Wave 2 operator apps and live checks once vendor registrations (`D23`, `D26`, `D29`, `D32`, `D35`)
  are ready.

- **2026-12-02, local `dba mcp` stdio bridge and `.mcpb` desktop extension (VX9/VX8, AN4 §7.2, MS12 §12.5).**
  Added `packages/cli/mcp.js`, `packages/cli/commands/mcp.js` and `packages/cli/mcp.test.js`:
  `dba mcp [--site dba|hashbin|cronly|subetha|URL]` bridges newline-delimited JSON-RPC 2.0 on
  stdin/stdout to any site's Streamable HTTP `/mcp` endpoint signed with this machine's enrolled
  device credential and fresh ES256 DPoP proofs (private key stays in the OS keychain or TPM),
  handling `401 use_dpop_nonce` (and timed RTT nonces), optional `DBA-Confirmation`, SSE
  responses, notifications and structured JSON-RPC error mapping. Added the `mcpb` Desktop
  Extension build (`manifest_version: "0.3"`, zero-dependency launcher `server/index.mjs`,
  512px icon and README) to `scripts/plugin-builds.mjs` and reproducible `.mcpb` archive packaging
  in `scripts/plugin-archives.mjs`. **Next:** `dba openai usage` (OA9 §12.2) and Azure Cost
  Management spend reads (`GET /api/v1/azure/usage`, MS11 §16.3).

- **2026-12-02, Azure Cost Management spend reads and local `dba openai usage` (VX10 spend rows, MS11 §16.3, OA9 §12.2).**
  Added `GET /api/v1/azure/usage` (`links:read`, `broker_fee` 20 µ$, D37) using an Azure link's
  `management` operation and `target.subscription_id` (requiring Cost Management Reader): defaults
  to `MonthToDate` `ActualCost` filtered to `target.foundry_resource` when present (or
  `scope=subscription`), with optional `Custom` `starting_at`/`ending_at`, `granularity`
  (`None`|`Daily`) and up to two `group_by` dimensions; passes DO request and row-write bounds in
  `src/broker-extras.test.js`. Added `packages/cli/openai-usage.js`, `packages/cli/commands/openai.js`
  and `packages/cli/openai-usage.test.js` (`dba openai usage [--month YYYY-MM] [--project proj_…]
  [--openai-only] [--json]`): reads OpenAI's `/v1/organization/costs` and
  `/v1/organization/usage/completions` locally with `OPENAI_ADMIN_KEY` (never sent to DBA) and
  prints totals beside the account's OpenAI links' monthly DBA fees. **Next:** `VX5` Entra workload
  trust policies (`src/providers/trust/entra.js`, MS10) and Google SPIFFE Agent Identity (GO10).

- **2026-12-02, Entra workload trust policies and Google SPIFFE Agent Identity (VX5, MS10, GO10).**
  Added `src/providers/trust/entra.js` registered in `TRUST_ADAPTERS` (`kind: "entra"`): matches
  per-tenant v2.0 issuer (`https://login.microsoftonline.com/<tid>/v2.0`), audience
  `api://devicebasedauth.org` (or `ENTRA_WORKLOAD_AUDIENCE`), immutable `tenant_id` (`tid`),
  `object_id` (`oid`), app role (`Workload.Exchange` default), optional `azp`/`appid`, `kind`
  (`managed_identity|service_principal|agent_identity`) and `xms_act_fct`, refusing delegated user
  tokens (`scp`), honoring `uti` for single-use replay protection, and gated by `entra_workloads`
  (default off in production until the operator Entra app API exists, on locally). Extended
  `src/providers/trust/google.js` with exact-matched SPIFFE principals (`match: { spiffe_id,
  issuer? }` on `accounts.google.com` or `*.googleapis.com`, rejecting wildcards and dot segments)
  producing `wl.google.spiffe_id`. Extended `dba workload token` with `--source azure` (Azure IMDS
  and `IDENTITY_ENDPOINT`/`IDENTITY_HEADER`). Documented `wl.entra` and `wl.google.spiffe_id` in
  `spec/credential.md` §6c. **Next:** `VX6/OA1/OA10` `require.chatgpt_workspace` and client-certificate
  CA binding (`cnf.ca`) behind `chatgpt_mtls`.

- **2026-12-02, client-certificate CA binding (`cnf.ca`) and `require.chatgpt_workspace` (VX6/VX7/OA1/OA10).**
  Added `require.chatgpt_workspace` (4–128 chars, offline check → `chatgpt_workspace_required` after
  `org_membership_required`) and optional `cnf.ca` validation on `at+jwt` connector tokens across
  all three verifiers (`packages/verify`, `packages/verify-python`, `packages/verify-go`), documented
  in `spec/evaluation.md` and `spec/credential.md` §6d, with six new conformance vectors in
  `spec/vectors/evaluation.json` (all 244 evaluation cases passing in JS, Python and Go). Added
  `clientCertFromRequest` (Cloudflare `request.cf.tlsClientAuth`, verified only) and
  `clientCertMatchesCa` to `@devicebasedauth/verify`: `createVerifier` enforces `cnf.ca` on connector
  tokens (`401 client_certificate_required` / `client_certificate_mismatch`) and ignores
  `chatgpt_workspace` on unbound connector calls. `connectorToken` and `signGatewayToken` bind
  `cnf.ca` for ChatGPT when `chatgpt_mtls` and `CHATGPT_MTLS_CA` are set; `/mcp/all` enforces it
  on inbound ChatGPT calls while keeping internal gateway → site tokens unbound. **Next:** check in
  with the owner on Wave 2 foundations (`VX3` `ProviderDO` core + `VX4(a)` routes + `VX10` operator
  payers) and vendor registrations (`D23`, `D26`, `D29`, `D32`, `D35`).

- **2026-12-02, VX3 operator-app data-platform core, GitHub GH1 adapter and VX14 fake GitHub (B12 GH1, B17 VX3/VX14).**
  Built the shared `ProviderDO` (`src/durable-objects/provider-do.js`, `PROVIDERS_DO` v3 migration,
  with `sealProviderSecret`/`unsealProviderSecret` in `src/services/sealing.js`), `AccountDO`
  install-index/preflight/charge ops (`src/durable-objects/account/provider-installs.js`),
  `PROVIDER_AUDIENCES` (`github.com`, `graph.microsoft.com`, `googleapis.com`, RegistryDO seed v12),
  D37 VX3 prices (`provider_token: 20`, `provider_proxy: 20`, `provider_proxy_mib: 5`) and the
  vendor-neutral VX3 core (`src/providers/platform/core.js`, `src/api/provider-platform.js`) with
  the GitHub App adapter (`src/providers/platform/github.js`, behind off-by-default `github_app`)
  and reusable `test-utils/fakes/github.js`:
  - `GET /api/v1/github/install`, `GET|POST /api/v1/github/installations`, `DELETE /api/v1/github/installations/:id`
    (verifies installation access via `GET /user/installations`, seals user tokens, stores repos by
    immutable numeric id, refuses agent browsers via VX13 `SENSITIVE_ROUTES`).
  - `POST /api/v1/github/token` (`provider_token`, `?dry_run=1`, narrows `repository_ids` and
    `permissions`, refuses proxy-only fine-grained grants with `403 github_grant_too_narrow_for_token`,
    records sealed handed-out tokens for early revocation via `POST .../revoke-tokens`, disconnect,
    `installation.suspend`/`deleted` webhooks, and automatic revocation when the DBA credential is
    revoked).
  - `GET|POST|PUT|PATCH|DELETE /api/v1/github/proxy/*path` (`provider_proxy` + `provider_proxy_mib`
    above 1 MiB, 10 MiB cap, `?dry_run=1`, resolves both `repositories/:id` and `repos/:owner/:repo`
    to immutable `repo:<id>`, enforces `ref:`, `path:`, `workflow:`, `environment:` and the GraphQL
    mutation allow-list, uses auto-refreshed sealed user tokens for Gists, folds conditional ETag
    `304` lookup into `get-install`, honors `Retry-After` throttling on both token mint and upstream
    calls, uses `redirect: 'manual'`, and returns VX1 `github_<status>` errors).
  - `POST /api/v1/github/webhook` (HMAC-SHA256 verified: `installation_repositories`,
    `installation.suspend`/`unsuspend`/`deleted`, `github_app_authorization.revoked`).
  - Fixed `meteredRead` in `src/index.js` so billable `GET` routes are not double-billed a `read`
    charge; verified `provider_token` and `provider_proxy` DO request and row-write bounds across
    Jan 15 and Jan 31 day/month rollovers in `src/github-platform.test.js`.
  - **Ops:** add `ProviderDO` to `COST_SAFETY_DO_NAMESPACES` before enabling `github_app` in
    production, and set `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`,
    `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET` (and optionally
    `PROVIDER_SEALING_KEYS`). **Next:** extend VX3 with Microsoft Graph (MS1) and Google Workspace
    (GO1) adapters or VX4(a) event routes (`POST /api/v1/<vendor>/routes`).

- **2026-12-02, VX4(a) event routes and GH7/VX7 GitHub membership webhooks (B12 GH4/GH7, B17 VX4/VX7).**
  Built the shared VX4(a) event route store, delivery-id deduplication and bounded alarm delivery in
  `ProviderDO` + `src/providers/platform/routes.js`, plus GitHub routes (`GET|POST /api/v1/github/routes`,
  `DELETE /api/v1/github/routes/:id`; `trust_change` D37, recent sign-in, refused to agent browsers;
  optional `whsec_` secrets sealed in `ProviderDO` and never returned):
  - Added `github.event`, `microsoft.event` and `google.event` to `SITE_EVENT_TYPES` across JS,
    Python and Go verifiers (and `EVENT_SOURCES[DBA_EVENT_SOURCE]`).
  - `POST /api/v1/github/webhook` dedupes by `X-GitHub-Delivery`, filters routes by event name,
    immutable `repository_ids` and `refs`, trims payloads to bounded `≤ 2 KiB` structured data,
    and acknowledges immediately; `ProviderDO.alarm()` charges `provider_event` (17 µ$, once per
    delivery even on retry), signs `site-event+jwt` (plus Standard Webhooks HMAC when configured),
    and delivers to `webhook`, `subetha` (via `joined-events-token`) or `cronly` with at most 2
    attempts within 10 minutes.
  - Added the GH7 / VX7 membership webhook adapter in `receiveGithubWebhook` (`organization`
    `member_added`/`member_removed` and `membership` `added`/`removed` -> `recordMembership`),
    updating `RosterDO` and linked accounts' membership caches and automatically offboarding
    (revoking) confirmed credentials when org/team membership ends.
  - Verified end-to-end in `src/github-routes-membership.test.js` (JS, Python, Go, lint and file
    sizes clean). **Next:** Microsoft Graph (`MS1`) and Google Workspace (`GO1`) VX3 adapters on
    the same `ProviderDO` + `core.js` framework.

- **2026-12-02, VX3 Microsoft Graph (MS1) and Google Workspace (GO1) adapters + VX14 fakes (B15 MS1, B16 GO1, B17 VX3/VX14).**
  Extended the shared VX3 core (`src/providers/platform/core.js`, split pure grant-evaluation helpers
  into `src/providers/platform/access.js`) for user-refresh-token adapters (`usesUserRefresh: true`),
  and added both remaining VX3 operator-app adapters behind their off-by-default flags:
  - **Microsoft Graph (`src/providers/platform/microsoft.js`, flag `microsoft_operator_app`):**
    `GET /api/v1/microsoft/install`, `GET|POST|DELETE /api/v1/microsoft/installations`, `POST /api/v1/microsoft/token`,
    `GET|POST|PUT|PATCH|DELETE /api/v1/microsoft/proxy/*path`. Entra v2.0 OAuth code exchange +
    scope-narrowed refresh-token rotation, `work` vs `personal` (MSA tenant) account-kind features,
    `*.ReadWrite` dominating `*.Read`, refusal of proxy-only grants on `/token`
    (`microsoft_grant_too_narrow_for_token`), fine-grained Graph proxy matching (Mail, Calendar,
    Drive path globs, Excel tables, SharePoint lists, Teams channels/chats, To Do, Directory), ETag
    `304` cache and `Retry-After` backoff; reusable fake `test-utils/fakes/graph.js`.
  - **Google Workspace (`src/providers/platform/google.js`, flag `google_operator_client`):**
    `GET /api/v1/google/install`, `GET|POST|DELETE /api/v1/google/installations`, `POST /api/v1/google/token`,
    `GET|POST|PUT|PATCH|DELETE /api/v1/google/proxy/*path`. Google OAuth 2.0 code/refresh exchange
    + `oauth2.googleapis.com/revoke` on disconnect, `workspace` (`hd`) vs `personal` account-kind
    features, refusal of proxy-only grants on `/token` (`google_grant_too_narrow_for_token`),
    multi-host allow-listed proxy matching across Gmail, Calendar, Drive, Sheets (with A1 ranges),
    Docs, Slides, Tasks, Forms and Chat; reusable fake `test-utils/fakes/google.js`.
  - Protected Microsoft and Google connect/disconnect routes in `SENSITIVE_ROUTES` (`agent-traffic.js`),
    regenerated OpenAPI and `llms-full.txt`, and verified end-to-end in
    `src/microsoft-google-platform.test.js`. **Next:** VX10 operator-paid broker tiers or check in
    with the owner on live vendor registrations (`D23`, `D26`, `D29`, `D32`, `D35`).

- **2026-12-02, VX4(a) watch routes for Microsoft Graph (MS4) and Google channels (GO4) (B15 MS4,
  B16 GO4, B17 VX4).** Microsoft and Google send only what DBA subscribed to, so each of their
  routes owns one vendor subscription (`src/providers/platform/watches.js`, with vendor parts in
  `watch-microsoft.js` and `watch-google.js`), on the same `ProviderDO` route store, queue and
  delivery as GitHub routes:
  - `GET|POST /api/v1/microsoft/routes`, `DELETE …/:id`: `source.resource` is `me/messages`,
    `me/mailFolders/<id>/messages`, `me/events`, `drives/<id>/root` or `sites/<site>/lists/<list>`;
    events are Graph change types. Creation needs the read consent for that resource
    (`microsoft_scope_missing` otherwise) and opens a Graph subscription with the owner's token
    (Graph's validation echo answered by `POST /api/v1/microsoft/notifications/:ref`).
    `POST /api/v1/microsoft/lifecycle/:ref` handles `reauthorizationRequired` (renew now),
    `subscriptionRemoved` (recreate with a new `clientState`) and `missed` (delivered as
    `lifecycle.missed` so consumers catch up).
  - `GET|POST /api/v1/google/routes`, `DELETE …/:id`: `source.resource` is `calendar:<id>` (a week)
    or `file:<id>` (a day); `POST /api/v1/google/channels/:ref` checks `X-Goog-Channel-Token`,
    ignores `sync`, dedupes on channel id + message number.
  - **Decisions:** the receipt URLs carry the installation (base64url of its id) instead of a
    global subscription index (plan said `/notifications` alone); secrets (`clientState`, channel
    token) are random per subscription and stored only as SHA-256 digests; each ProviderDO renews
    its own watches from its alarm at two-thirds of their lifetime (no hourly-cron scan); renewal
    charges the new `provider_watch` price (362 µ$, the family floor set by Drive file channels
    renewed every 16 hours) once per 30 days, so creation stays `trust_change`; a 402 or a refused
    refresh token stops the route (`watch.status: stopped`, `stopped_reason`), shown in the list.
    Deliveries are thin (`microsoft.event` / `google.event` with ids, change type, resource path);
    consumers read the item through the VX3 proxy with their own grant.
  - Fakes: Graph subscriptions (with the validation echo) and Google channels/stop;
    `src/provider-watch-routes.test.js` covers forged secrets, dedupe, filters, renewal, period
    charging, recreate-on-removal, balance stop, delete-at-vendor and the per-renewal cost bound.
    Live check: `docs/ops/live-checks.md` (watch routes). **Next:** server-side item fetch and
    Graph delta / Calendar sync-token catch-up; Pub/Sub sources (Gmail watch, Workspace Events
    API) once the operator Google project exists; VX11 cronly `microsoft`/`google` actions.

- **2026-12-02, VX11 cronly provider actions (GH6, MS5, GO5; cronly B4, `d37a9eb`).** cronly's
  `github`, `microsoft` and `google` actions share one operation table
  (`cronly/src/services/provider-action.js`: operation → proxy method, path template, body mapping,
  plus a raw `request`) and one executor that sends the job's J6 credential, whose audience is the
  vendor's (`github.com`, `graph.microsoft.com`, `googleapis.com`), with a DPoP proof to
  `https://devicebasedauth.org/api/v1/<vendor>/proxy/…`. DBA enforces the grant and the consent;
  cronly holds no vendor token. **Decisions:** parameters may use variables, run built-ins and
  trigger input but never secrets (they would leave for the vendor); path ids are re-checked after
  rendering and encoded as one segment; Gmail header fields refuse line breaks; refusals map to the
  shared states (`*_scope_missing` → needs scope, `*_admin_consent_required` → needs admin consent,
  `*_not_installed` → needs installation, `forbidden`/`wrong_audience`/`credential_budget_reached`
  → needs approval). Template token expansion for handout grants is not offered: every call goes
  through the proxy. Not yet run against a live vendor. **Next:** subetha's `as_me` mode and the
  `outlook`/`gmail` transports on the same proxy.

- **2026-12-02, VX11 subetha `as_me` endpoints (GH6, MS6, GO6; subetha `41784bc`).** A webhook
  endpoint with `format: "as_me"` posts each message as the owner: `teams` (Graph channel message,
  `ms:teams:send` on `channel:<team>/<channel>`), `google_chat` (`google:chat:send` on
  `space:<id>`), `github_comment` (`github:issues:write` on `repo:<id>`), `outlook`
  (`me/sendMail`, `ms:mail:send` on `mailbox:me`) and `gmail` (`google:gmail:send` on
  `mailbox:me`), all through `https://devicebasedauth.org/api/v1/<vendor>/proxy/…`. Each endpoint
  gets its own P-256 key and DBA credential (subetha's transform-key module, now generic over
  audience and action) approved for exactly that one action and resource with a monthly limit;
  `POST /v1/endpoints/as-me` → approve → `POST /v1/endpoints/:id/as-me/finish` verifies the
  endpoint. Renewed daily a week before expiry, revoked on endpoint or account deletion.
  **Decisions:** mail recipients are fixed at setup (the grant is `mailbox:me`, so the recipient
  list is subetha's guard, not DBA's); no separate `outlook`/`gmail` transports (the cross-SDK
  transport list stays unchanged; they are modes of the webhook transport); message text is data
  (HTML-escaped for Teams, markdown and `@` mentions neutralised for GitHub and Chat, header line
  breaks removed for mail); one `as_me_send` surcharge per delivery for every mode (charged once
  per reservation) instead of a per-mode price; DBA refusals fail the delivery, 429/5xx retry.
  Also fixed subetha main's site build (a new docs page missing from navigation). Not yet run
  against a live vendor. **Next:** server-side item fetch and delta/sync-token catch-up for watch
  routes; Pub/Sub sources (need the operator Google project, D35); VX10 operator payers; VX7
  vendor sign-in adapters.

- **2026-12-02, VX4(a) item fetch and cursor catch-up (MS4, GO4).** The `ProviderDO` alarm now
  does the watch-route work before delivering (`src/providers/platform/watch-sync.js`), with the
  route owner's stored token, as the plan's "enrich through the VX3 proxy with the route owner's
  grant". Two modes per source (`mode(source)` in each watch adapter):
  - `fetch`: Graph mail and events (the notification names the item) and Drive file channels:
    the event carries a trimmed `data.item` (subject, sender, times, links; never bodies). A failed
    read still delivers, thin, with `item_unavailable`.
  - `sync`: Graph `drives/<id>/root` and `sites/<s>/lists/<l>` (notifications only say the drive
    changed) and Calendar channels (calls carry no item): notifications only mark the route due;
    the alarm lists changes from its cursor (Graph delta link from `token=latest`, Calendar
    `nextSyncToken`) and queues one event per changed item, deduplicated by item and version. The
    same listing is the catch-up after `missed` and after a recreated subscription; a 410 restarts
    from now with one `resync` event.
  **Decisions:** the cursor advances only once every listed change is queued (a full queue or an
  error repeats the listing, never skips); at most 25 changes over three pages per listing (more
  continue on the next alarm); the first cursor is taken at creation, before the subscription
  opens; a calendar whose first listing needs more than four pages of 2,500 gets no cursor and
  stays thin (`watch.sync_unavailable`); Graph delta does not say created vs updated, so equal
  created and modified times count as `created`. Pricing: watch-route deliveries are a new
  `provider_watch_event` (20 µ$, the family floor: `provider_event`'s work plus the token refresh,
  vendor read and event rewrite; measured 2 DO requests and 6 rows per event); GitHub routes and
  VX2 events keep `provider_event` (17 µ$); a listing that finds nothing is uncharged bounded
  operator cost. Not yet run against live Graph or Google. **Next:** Pub/Sub sources (Gmail watch,
  Workspace Events API) once the operator Google project exists (D35); Graph Event Grid; VX10
  operator payers; VX7 vendor sign-in adapters; VX12 hashbin import sources.

- **2026-12-02, VX12 imports with proxy-asserted provenance (GH5, MS13, GO12; DBA side).**
  `POST /api/v1/<github|microsoft|google>/import` (`src/providers/platform/imports.js`) is the
  plan's source adapter for the vendors whose origins DBA may fetch: it resolves a fixed version,
  reads one file with the caller's grant through the proxy's own steps (`matchRequest`, the grant
  check, `vendorTokenFor`, now shared with the proxy), hashes it and answers the bytes with a
  `dba-provenance+jwt` whose source is `asserted_by: "proxy"` (spec/provenance.md §4). GitHub
  `github.commit` (a `ref` is resolved to its commit; files GitHub does not inline come from their
  blob), Microsoft drive items at their `eTag` (the `/content` redirect is followed without the
  token, only to Microsoft's storage hosts), Google Drive files at `headRevisionId` and
  Docs/Sheets/Slides exported in a chosen format at the file's `version`. **Decisions:** Microsoft
  and Google versions are read again after the download and a change answers 409
  `import_source_changed` (no statement about bytes of an unknown version); a grant limited to
  paths allows the ref resolution and blob read for the path being imported; priced as its parts
  (`provider_proxy` per vendor call, at most three; `provider_proxy_mib`; `provenance_sign`), with
  calls before a failure charged, and the dry run quoting the most. Not yet run against live
  vendors.
- **2026-12-02, VX12 hashbin import sources (hashbin B23, `2528196`).** `PUT
  /api/imports/<github|microsoft|google>` gives each source its own DBA credential (P-256 key
  sealed in the profile as publish steps, with its own sealing purpose) for one read action
  (`github:contents:read`, `ms:files:read`, `google:drive:read`) on the resources the publisher
  chose, approved on DBA and checked at `POST …/finish` (no more than was asked);
  `POST /api/imports/<vendor>/run` (`content:write`, 1¢ plus the upload price) calls DBA's import
  with that credential, stores the bytes as an ordinary upload and keeps the `proxy`-asserted
  statement on the content (verified against the stored bytes, free as part of the import).
  hashbin's `step-keys.js` now serves any audience.
- **VX12 sync (2026-12-02).** Event routes (GitHub routes and Microsoft/Google watch routes) take
  a fourth destination, `{ kind: "hashbin", sync_id: "syn_…" }`: the alarm posts the same signed
  `site-event+jwt` to `https://hashbin.org/api/imports/sync/<id>` (the joined endpoint locally),
  with the usual `provider_event` charge and retry rules. hashbin: `POST
  /api/imports/<vendor>/syncs` (1¢) ties a source (a GitHub ref, a OneDrive item, a Drive file)
  to one of the publisher's personal aliases; the public sync route checks DBA's signature and
  that `acct` is the sync's DBA account (the same 404 otherwise), skips events about another
  repository, ref or item or a deletion, runs each event id once (released on a 5xx so DBA's
  retry runs it), re-imports at the run price (a push at its `sha`) and repoints the alias.
  hashbin's vendored verifier was refreshed to `662871c` for the vendor event types. Not run
  against live vendors.
- **VX12 GitHub releases and Gists (2026-12-02).** `POST /api/v1/github/import` also takes
  `{ repository_id, tag, asset }` (the tag resolved to its commit, the asset found by name and
  downloaded from `*.githubusercontent.com` without the token; a `github.release` statement,
  three proxy calls) and `{ gist_id, revision?, file? }` (one call with the account's GitHub user
  token under the new `github:gists:read` action, RegistryDO seed v13; a `github.gist` statement
  that now allows an optional `path`, in all three verifiers). Gist files GitHub truncates
  (over 1 MiB) answer 413 for now. **Next:** hashbin release syncs and sources, Google Photos;
  publish back; living documents.
- **VX12 Google Photos (2026-12-02).** The Library API only serves app-created items now, so Photos
  come through the Photos Picker: the Google proxy routes `photospicker/v1/sessions[/<id>]` (create,
  poll, delete) and `photospicker/v1/mediaItems` to `photospicker.googleapis.com`, and
  `photos/media/<path>` to a picked item's `baseUrl` on `lh3.googleusercontent.com` (which needs
  the user's token), all under the new `google:photos:read` action
  (`photospicker.mediaitems.readonly`, RegistryDO seed v14, a `photos` feature on both account
  kinds). `POST /api/v1/google/import` takes `{ picker_session_id, media_item_id }`: the session's
  picked items are listed (two pages at most), the item downloaded in its original form (`=d`, or
  `=dv` for a video) and a `google.photos` statement signed (three calls). An item not picked in
  that session answers 404 `import_not_found`; a `baseUrl` off `lh3.googleusercontent.com` 502.
  The operator client's consent screen does not ask for the Picker scope yet (D35). Not run
  against live Google. **Next:** hashbin Photos sources; publish back; living documents.
- **VX3 proxy bodies as bytes (2026-12-02).** The proxy forwarded bodies as decoded text, which
  corrupted binary uploads (a OneDrive `content` PUT of an image); it now forwards the bytes as
  sent, still parsing JSON bodies for resource matching. The Google proxy also routes `PATCH
  upload/drive/v3/files/<id>?uploadType=media` (new contents for an existing file, `file:<id>`,
  `google:drive:write`) for hashbin's publish back; creating Drive files stays outside the proxy.
