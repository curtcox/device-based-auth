# Vendor integrations: progress log

Progress on [vendor_integrations.md](vendor_integrations.md) (STATUS B17), newest last, with the
decisions made while building (change them there if they turn out wrong).

Entries from 2026-11-29 (wave 0 and the start of wave 1) are in
[vendor_integrations_progress_2026-11-29.md](vendor_integrations_progress_2026-11-29.md).

- **2026-11-30, EMA express setup (VX6, AN10).** Scope `ema_issuer:manage` (`EMA_SCOPE` in
  `src/auth/scopes.js`; not a USER_SCOPE, so no API key, device grant or other client can hold it):
  `mcpScopes` accepts it only for Claude's known CIMD client at its exact pinned redirect, on DBA's
  own `/mcp` resource (never a connector site); the consent page describes it only to Claude.
  `PUT /api/v1/ema/issuer { ema_issuer }` (access `EMA_SCOPE`: an OAuth token carrying it;
  `trust_change`, D37) registers a Claude issuer (`identity.anthropic.com/issuers/…`) exactly as
  `POST /assertion-issuers` does (one account per issuer, 409 `issuer_registered_elsewhere`,
  security notice); discovery advertises `ema_setup_endpoint` and the scope
  (`src/ema-setup.test.js`). Decisions: no recent-sign-in check at the PUT, since the consent that
  granted the scope required one; only Claude issuers here (a customer IdP goes through the
  dashboard); idempotent and free when the issuer is already this account's. Also:
  `frontend/llms-full.txt` reached its limit, so the pricing sheet moved to its own generated
  `frontend/llms-pricing.txt` (llms-full links to it), 160 → 139 KiB.
- **2026-11-30, gateway and agent keys (VX8, VX9).** `POST /mcp/all` (`src/api/gateway.js`,
  `src/services/gateway.js`, `src/gateway.test.js`): tools are the sites' own, flat
  (`<namespace>_<name>`), generated into `src/services/gateway-tools.js` from `spec/tools/` by
  `scripts/generate-gateway-tools.mjs` (docs:generate; drift-tested), plus `explain_setup`. Callers
  are connector records: an OAuth access token for resource `/mcp/all` (the consent names actions on
  every site; `exact`, so the gateway's consent can narrow a site too; refresh slot `gateway` on
  the record), or an agent key. A site tool charges `gateway_call` (20 µ$, D37 proposal, floor 7;
  503 until settled) before a 5-minute single-site connector token is minted and one JSON-RPC
  `tools/call` goes to the site's MCP URL (JSON or SSE answers; over 120,000 characters, non-2xx
  and timeouts become tool errors, the charge stands); `tools/list` and `explain_setup` cost a
  read; `initialize`/`ping` check only the token. Agent keys `dbag_` (`/api/v1/agent-keys`):
  their own connector record (`agent_key.hash`, status index, `issue` price, 1–90 days, default
  30; renew at the `renew` price; revoke with the credential), at most 25 live, refused at any
  route but the gateway. `GET /api/v1/gateway/policy?host=managed-agents|responses|codex`
  generates permission policies from annotations. Decisions: the gateway authenticates its own
  callers (PUBLIC route) so its tokens never act as API keys; agent keys are opaque HMAC tokens
  checked against the record rather than long-lived bearer JWTs the sites would accept offline,
  so the sites taking them directly is a sibling pass (introspection or exchange) still to
  design. Not yet: `quote_plan` and `joined_balances` composites (joined_balances done below), MCP tasks for long calls, the
  four plugin builds, vault and Codex network-secret recipes (docs samples), CLI `dba agent-key`.
- **2026-11-30, plugin builds (VX8, AN4/OA3/MS7/GO7).** Source in `packages/plugin/`
  (`plugin.json`, five host-neutral skills: connect-the-sites, balances-and-spend,
  schedule-with-cronly, notify-with-subetha, give-an-agent-access); `scripts/build-plugins.mjs`
  (in docs:generate) writes `packages/plugin/dist/{claude,openai,microsoft,google}`;
  `scripts/plugin-builds.test.js` checks drift, skill names and descriptions, that every tool a
  skill names exists in the gateway's list, no hooks, and the server URLs. Claude: only the gateway
  (owner, 2026-11-30: listing each site's server too offered every tool twice). ChatGPT/Codex:
  only the gateway (one remote server per plugin).
  Microsoft 365: unified manifest 1.30, declarative agent v1.6 (instructions: the first skill in
  full, the others by name, ≤ 8,000 characters), plugin manifest v2.4 with the gateway as a
  `RemoteMCPServer` action, generated icons (stored-deflate PNGs so the bytes never depend on the
  zlib version). Google: Antigravity `mcp_config.json` and a Gemini CLI extension (`GEMINI.md` from
  the skills, one TOML command per skill). Antigravity added as a known CIMD client. Decisions:
  skills carry no code samples (the docs-samples rule would need them executed) and describe tools
  by their gateway names with a host note for the unprefixed site names; hashbin is described only
  through its balance tool, since its catalog has nothing else yet; the vendor manifests follow
  the plans' field names but have not been through the vendors' validators (README says so);
  `agentSkills` in the Microsoft manifest is left out until its shape is checked. Not yet:
  publishing (a public plugin repository, the marketplaces and directories: VX15),
  `scripts/publish-skills.mjs`, the Teams OAuth registration id, the MCPB desktop extension, MCP
  Apps, a dashboard form for agent keys.
- **2026-11-30, agent keys in the dashboard (VX9).** The API keys page gains an Agent keys
  section (`frontend/js/dashboard-agent-keys.js`): pick site actions from each site's catalog
  (service reads preselected, sign-in never offered), 1–90 days, the key shown once with the
  gateway URL; renew and revoke per key (revoke is the credential's DELETE). E2E in
  `frontend/tests/dashboard.spec.js` checks the key is refused as a bearer at the API.
  Decision: no `dba agent-key` CLI command, since creating one needs a recent dashboard sign-in
  and listing is already `GET /api/v1/agent-keys`.
- **2026-11-30, `joined_balances` on the gateway (VX8, AN3).** A composite tool
  (`balanceTools`, `joinedBalances` in `src/services/gateway.js`): every reached site's own
  `balance` tool the record has every scope for, called in parallel, with `not_asked` naming the
  others and why (not connected, no balance tool, not granted). Priced as a read plus one
  `gateway_call` per site asked, charged together before any call (no new operation, so no new
  counts). subetha has no balance tool in its catalog, so it is always `not_asked`. The
  balances-and-spend skill names it. Decision: `quote_plan` is not built, because the sites' MCP
  tools have no common dry-run argument (only subetha's `estimate_cost` and cronly's `quote`); it
  waits on a J8 convention for dry runs over MCP.
- **2026-11-30, model broker core with the link payer (VX10, AN7 link part).**
  `POST /api/v1/claude/messages` (`src/api/broker.js`, `src/services/broker.js`,
  `op_broker_token` in `account/links.js`, `src/broker.test.js`): Anthropic's Messages body plus
  an optional `link`; the account's live Anthropic link (the one named, else the only one that
  serves the family; 402 `no_payer` with `payers_tried`, 409 `link_required`) mints its cached
  vendor token and the call goes to `api.anthropic.com` with it; the answer is Anthropic's,
  streamed when asked, with `DBA-Payer`, `DBA-Link`, `DBA-Cost-Microdollars`; vendor errors in the
  VX1 shape (`anthropic_<status>`; the link's 401/403 become 502). One charge, `broker_fee`
  (20 µ$ D37 proposal, floor 12; 503 until settled), which covers the link token, so the call is
  not also charged `link_token`; refusals before the vendor call cost nothing, the fee stands once
  the vendor is called. Families are data (`FAMILIES`: vendor, forbidden members, routes per link
  provider), so OpenAI, Gemini, Foundry and Vertex are table rows. Decisions: no new grant
  vocabulary yet; access is a new DBA scope `models:invoke` (action `dba:models:invoke`), whose
  `resources` name models as `<family>/<model>` globs (checked in the handler, since the router's
  scope check has no resource, so the route is declared AUTHENTICATED); the plan's grant fields
  (`models`, `max_tokens`, `tools`, `billing`) wait until a second payer needs them, and until then
  `tools`, `tool_choice`, `mcp_servers`, `container` and `metadata` are refused and `max_tokens`
  is capped at 64,000; the `anthropic-version` header is passed through, `anthropic-beta` is not.
  Not yet: the `balance` and `linked` payers (wave 2, D26), the per-account HMAC end-user id
  (operator-paid only), Foundry and Vertex routes, the OpenAI and Gemini families, the broker
  ledger's token counts (the vendor bills the user's own organization on a link), cronly `ai`
  and `agent_session`, spend rows.
- **2026-11-30, Claude on Vertex AI in the broker (VX10, GO13 link part).** A second route in
  `FAMILIES.claude`: a Google link with the `vertex` operation and `target.project_id` and
  `region` serves Claude (`rawPredict`/`streamRawPredict` at `<region>-aiplatform.googleapis.com`,
  `global` at `aiplatform.googleapis.com`; the model moves into the URL and `anthropic_version:
  vertex-2023-10-16` into the body); vendor errors are `google_<status>`. Routes gained
  `serves(link)`, `url(paid, body)` and `body(body)`. Not yet: Foundry (Azure link), whose
  endpoint is per resource and needs a target field the Azure link does not have yet.
- **2026-11-30, OpenAI family and Foundry in the broker (VX10; OA7, MS11 link parts).**
  `POST /api/v1/openai/responses`: OpenAI's Responses body through an OpenAI link (flag
  `openai_wif`) or an Azure link; `max_output_tokens` 1–64,000; `store` forced false (an explicit
  `store: true` is refused, and so are `conversation`, `previous_response_id`, `background`,
  `prompt`, `tools`, `tool_choice`, `user` and a caller's own `safety_identifier`);
  `safety_identifier` is `vendorUserId` (HMAC of the account under `TOKEN_SIGNING_KEY`, label per
  provider), stable per account and unlinkable across providers. Azure links gain an optional
  `target.foundry_resource`; with it, `foundry` links serve Claude at
  `<resource>.services.ai.azure.com/anthropic/v1/messages` and Azure OpenAI at
  `<resource>.openai.azure.com/openai/v1/responses` (`model` is the deployment name; errors
  `microsoft_<status>`). The `foundry` token scope is now `https://ai.azure.com/.default`
  (MS §16.1; unverified until the live check). Same `broker_fee`. Families gained `prepare` and
  `tokenField`. Not yet: background responses on
  links (needs the retrieve/cancel routes), the operator and Linked-billing payers.
- **2026-11-30, Gemini in the broker (VX10, GO13 link part).** `POST /api/v1/gemini/generate`:
  Vertex AI's `generateContent` body plus the broker's own `model` and `stream`, which move into
  the URL (`:generateContent` or `:streamGenerateContent?alt=sse`) through a Google link naming
  `project_id` and `region`; `generationConfig.maxOutputTokens` 1–64,000 is required; `tools`,
  `toolConfig`, `cachedContent` and `labels` are refused. All three families (claude, openai,
  gemini) now have a link route; the operator (`balance`) and Linked-billing payers wait on D37
  and the registrations (wave 2).
- **2026-11-30, shared origins for vendor hosts (VX13).** `SHARED_ORIGIN_SUFFIXES` gains
  `sharepoint.com` (SPFx web parts share the tenant's origin, MS9) and `googleusercontent.com`
  (Apps Script HTML, GO8); frame release 1.2 (`frontend/frame/v1.2/`) carries the list, and the
  approval page, which imports the Worker's copy, warns for them at once on every release.
  `github.io` was already there. Claude and ChatGPT artifact/app sandbox hosts are not listed
  yet: whether they can embed the frame at all is unchecked (live check), and approvals stay on
  devicebasedauth.org either way (VX13's rule). Not yet: VX13's Web Bot Auth verifier and sensitive-action list (wave 3).
- **2026-11-30, Web Bot Auth verifier (VX13, VX14 vectors).** `verifyWebBotAuth` in
  `packages/verify` (`web-bot-auth.js`), `verify_web_bot_auth` in Python and `VerifyWebBotAuth` in
  Go pass `spec/vectors/web-bot-auth.json` (22 cases, written by
  `scripts/generate-web-bot-auth-vectors.mjs` from the JS reference with TEST-ONLY Ed25519 keys).
  RFC 9421 with the web-bot-auth profile: label tagged `web-bot-auth`, Ed25519 only, `created` and
  `expires` at most a day apart (60 s skew), `@authority` always covered and `signature-agent`
  covered when sent, `keyid` the RFC 7638 thumbprint of a key in the agent's directory. Covered
  components: `@method`, `@authority`, `@scheme`, `@path`, `@query` and header fields (no
  component parameters except `key` on `signature-agent`, no `@target-uri`). `Signature-Agent` may
  be an item (`"https://chatgpt.com"`) or a dictionary (`g="https://agent.bot.goog"`, covered as
  `"signature-agent";key="g"`, the form the Google plan §15.3 records); the agent is the covered value.
  Directories are data (fetching and caching them is the caller's job); known agents are
  `https://chatgpt.com` and `https://agent.bot.goog`, the latter from the Google plan and not yet
  checked against a live request. Nonce replay is the caller's (the nonce is returned). Also:
  `scripts/verify-production.mjs` now retries the deployed-commit check (2 minutes) and the frame
  integrity check, which failed three deploys while the edge still served the previous version.
- **2026-11-30, agent traffic on DBA (VX13, OA §13.3, GO §15.3).** `src/services/agent-traffic.js`:
  `SENSITIVE_ROUTES` (approving enrollments, step-ups, gate requests and links, group answers and
  sign-ins; OAuth consent; issuing credentials, joined credentials and enrollment tokens; API and
  agent keys; links, trust policies, assertion issuers, EMA; audiences; gates and sign-in gates;
  recovery, recovery codes, email, Clerk link, account settings, push subscriptions) answer 403
  `agent_not_allowed` ("do it yourself on your own device") to any request with Web Bot Auth
  headers (`Signature-Agent`, or a `Signature-Input` tagged `web-bot-auth`) or a Cloudflare
  `verifiedBotCategory`, whether or not the signature verifies, so refusing fetches nothing.
  `POST /api/v1/payments/checkout` from an agent: at most $50 started per 24 hours (the OA §13.3
  proposal; abandoned checkouts count), audit row `deposit.agent_started` naming the claimed agent
  (known agents only), a push notice at once, and `metadata.agent` on the Stripe session.
  Unsigned agent browsers look like any browser and are not caught. Not yet: the
  same rule on hashbin, cronly and subetha (their repos); whether ChatGPT's cloud browser signs
  the page's own fetch() calls as well as navigations (live check).
- **2026-11-30, provenance statements (VX12, VX14 vectors).** `spec/provenance.md`: a
  `dba-provenance+jwt` JWS by the issuer key with `aud` (the site), `sub` (the publishing account),
  `jti` (`prv_…`), `iat` (no expiry), `content` (`sha256`, optional `size` and `media_type`) and
  `source` (`kind`, `asserted_by` publisher|workload|proxy, and the kind's members; nothing else
  allowed). Kinds: `upload`, `github.commit|release|gist|actions`, `claude.artifact|file`,
  `chatgpt.work|site`, `codex`, `microsoft.onedrive|sharepoint|word|excel|powerpoint`,
  `google.drive|docs|sheets|slides|photos`, `google.ai_studio`, `gemini.canvas`, each with what
  made it ("Made with Claude"). `verifyProvenance` / `verify_provenance` / `VerifyProvenance` pass
  `spec/vectors/provenance.json` (25 cases, signed once by `scripts/generate-provenance-vectors.mjs`
  with the TEST-ONLY issuer key of credentials.json). `POST /api/v1/provenance` (scope
  `provenance:sign`, new first-party action, seed v9) signs publisher-asserted statements;
  `provenance_sign` 10 µ$ (floor 7), D37 proposal, so 503 `prices_pending` in production. Not yet:
  `proxy` statements (wait on the GH1 proxy and the vendor import paths), hashbin showing and storing them (its repo), the
  source adapters, sync, living documents and enhance.
- **2026-11-30, workload-asserted provenance (VX12, GH5 Actions path).** A GitHub Actions workload
  credential (DPoP) may call `POST /api/v1/provenance` with `site` and `content` only: DBA signs a
  `github.actions` statement, `asserted_by: "workload"`, from the credential's verified `wl.github`
  claim, for one of its audiences (`wrong_audience` otherwise), charged to the policy owner. The
  route is now `AUTHENTICATED` with the scope check in the handler. Not yet: `hashbin-publish`
  asking for it (dba-actions repo) and hashbin storing it.
- **2026-11-30, audit rows name the agent (VX13).** `src/utils/request-context.js`
  (AsyncLocalStorage): the Worker runs an agent's request with its name as `via`, `rpc()` sends it
  as `DBA-Via`, AccountDO runs the operation in that context and `audit()` adds `via` ("ChatGPT
  agent", "Google agent", "an agent browser") to every row the operation writes. The dashboard's
  audit trail shows it with the other details. Other Durable Objects keep no audit rows.
- **2026-11-30, background responses in the broker (VX10; OA7, MS11 link parts).** OpenAI's
  `background: true` is now allowed on `POST /api/v1/openai/responses` (OpenAI and Azure OpenAI
  links): `store` is set true for it alone (OpenAI requires it; the response is kept in the link
  owner's own organization, never operator-paid, so VX10's retention rule holds), an explicit
  `store` must match, and background responses are not streamed. AccountDO remembers which link
  and model made each one (`brsp:<id>`, 30 days, as long as OpenAI keeps it; each save drops at
  most one expired row); `GET /api/v1/openai/responses/:id`, `POST …/:id/cancel` and `DELETE
  …/:id` go through that link under the same model grant (`model_not_granted` otherwise), each
  one `broker_fee`; an unknown, other account's or expired id is 404 `response_not_found` before
  any charge, and a delete forgets the row. `broker_fee` counts rose to cover the extra
  operations (floor 12 → 16, still under the 20 µ$ proposal). Not yet: live checks against
  OpenAI and Azure.
- **2026-11-30, Provider links page and spend rows (VX2 UI, VX10 spend rows).** The dashboard
  had no page for links, though link alerts point at `#links`: `frontend/js/dashboard-links.js`
  lists each link (status, vendor target, errors, verified and next-check times, setup snippets
  with copy buttons), verifies and deletes it, and creates one from a per-provider form (Google
  Cloud, Azure, Anthropic, OpenAI; kinds and target fields). AccountDO keeps one `lspend:<link>`
  row per link (UTC month, µ$, calls, link_token and broker_fee counts), written in the same
  transaction as each paid token, and `GET /api/v1/links` returns it as `spend_month`; the page
  shows it per link and in total. It is DBA's fees only: the vendor bills its usage to the
  owner's organization, and vendor-side cost (Anthropic usage API, Azure Cost Management, Google
  budgets) is not read yet. `link_token` and `broker_fee` counts gained the row (floors 13 and
  18, under the 20 µ$ proposals). Playwright: `frontend/tests/links.spec.js`. Not yet: proxy and
  event spend (no VX3 proxy yet), vendor-side cost, consent status for operator apps (wave 2).
- **2026-11-30, workload credentials in the verifiers (VX5, VX14 vectors).** `isWorkload` /
  `is_workload` / `IsWorkload` (a verified credential with a `wl` claim or device kind
  `workload`) and a verifier option `refuseWorkloads` / `refuse_workloads` / `RefuseWorkloads`
  that refuses them with 403 `workload_not_accepted`, for sites that reserve their actions for
  people (credential.md §6c's "MAY refuse"); `createSiteAuth` passes it through. Three credential
  vectors (a GitHub Actions workload credential, its bearer access-token form, and an ordinary
  device credential) carry a `workload` answer every runner checks. Tested against a real bearer
  exchange in `src/workload-trust.test.js`. Google-kind (`wl.google`) vectors wait on a Google
  exchange case worth freezing.
- **2026-11-30, live-check runbook (VX14).** `docs/ops/live-checks.md` turns the vendor plans'
  owner checks into ordered steps with expected results and the open question each settles.
  Runnable now (not D37-priced): Claude connecting to `/mcp`, agent browsers against the
  sensitive-action rule (does ChatGPT sign the page's `fetch()` calls; is Google's agent
  `agent.bot.goog`), the frame in vendor sandboxes. After D37: Google and Azure links with Vertex
  and Foundry (including the refused probe, the `foundry` scope and Azure background responses),
  Anthropic and OpenAI links once their flags can be on, `setup-dba` with workload provenance,
  EMA and the gateway. None has been run yet.
- **2026-11-30, resuming background streams (VX10) and a Google workload vector (VX14).**
  `GET /api/v1/openai/responses/:id?stream=true&starting_after=N` forwards just those two
  parameters (checked before any charge) and passes the vendor's event stream through; one
  `broker_fee`. A `wl.google` workload credential joins the credential vectors (`workload: true`
  in all three runners).
- **2026-11-30, live checks of client registration (VX6, live-checks §1.1, protocol part).**
  Against production: the 401 on `/mcp` names its resource metadata, the authorization server
  advertises CIMD, DCR and S256, and DCR registers a loopback public client. The vendors' live
  documents found three problems, fixed: **ChatGPT's** (`https://chatgpt.com/oauth/client.json`)
  names `token_endpoint_auth_method: private_key_jwt` (RS256, `jwks_uri`) with `none` also
  supported, and DBA refused it (`invalid_client`), so ChatGPT could not connect at all; a document
  listing `none` among its supported methods is now a public client (its assertion is ignored,
  PKCE binds the code). **Claude Code** now has a document
  (`https://claude.ai/oauth/claude-code-client-metadata`, loopback redirects) and was shown as an
  unknown app; the known client pins it. **The dba CLI's** document
  (`/clients/dba-cli.json`), named by its known-client entry, was a 404; it is now published.
  Claude's (`mcp-oauth-client-metadata`) and Antigravity's matched. After the deploy, ChatGPT and
  Claude Code are known clients in production; the dba CLI's document still failed because a Worker
  cannot fetch its own origin, so DBA's own documents now come from its static assets. Claude
  artifacts cannot embed the frame at all (the artifact sandbox refuses other sites' iframes, per
  the Artifact runtime's rules), so they link out to devicebasedauth.org as VX13 requires, and no
  shared-origin entry is needed for them. Not checked yet: the signed-in
  half (consent, token, tools) with a real client, and verifying ChatGPT's `private_key_jwt`
  assertion against its JWKS, which would prove the token request is ChatGPT's.
- **2026-11-30, registered clients (VX6; MS §10.1, GO §11–§12).** The Clients page the
  confidential-clients entry left open, as a section of the dashboard's API keys page
  (`frontend/js/dashboard-oauth-clients.js`): pick a product (Teams Developer Portal, Copilot
  Studio manual, Power Platform connector, Gemini Enterprise, Looker Studio connector, or Other),
  and DBA registers a confidential client and shows its id, secret (once) and the endpoints and
  resources to paste. `src/auth/client-presets.js` holds each product's redirect (exact, or a
  prefix ending in the product's own id), all `verified: false` until live-checks §1.4 runs;
  Other takes any https redirect, as DCR does. `GET/POST/DELETE /api/v1/oauth-clients` (SESSION,
  free; `src/api/oauth-clients.js`, `src/oauth-clients.test.js`) call the same `issueClient` as
  `/oauth/register`, so the stateless-client decision holds: the account keeps a memo (`ocl:<id>`,
  at most 20; never the secret or its digest) that the list shows with this account's live
  connection for the client; forgetting it leaves the client working, and a lost secret is
  replaced by registering again. Not yet: the live checks; the Power Platform connector
  definitions themselves (MS8) and the Microsoft 365 app package naming a registered client.
- **2026-11-30, `dba claude vault add` (VX9, AN5 §8.1).** The Managed Agents vault recipe as a
  CLI command (`packages/cli/vault.js`, `commands/claude.js`, `vault.test.js`). Decision: each
  vault registers its own public DCR client ("Managed Agents vault vlt_…", loopback redirect)
  rather than using the dba CLI's CIMD client, because connector records are one per client: a
  shared client would merge every vault (and the CLI's other uses) into one record, so none could
  be revoked alone. The command opens the consent page, takes the code on 127.0.0.1 (state and
  RFC 9207 `iss` checked), redeems it, and creates an `mcp_oauth` credential with
  `client.beta.vaults.credentials.create` from `@anthropic-ai/sdk` 1.15 (now an optional
  dependency of the CLI, so the lockfile has it; the owner's own Anthropic login, never sent to
  DBA): refresh at DBA's token endpoint with `token_endpoint_auth: none`, `resource` and the
  granted `scope` (DBA rotates the refresh token; tested as Anthropic sends it). `--print` writes
  the credential instead. Smoke-tested against `dev:local` with `--print`. Not yet: a live run
  with a real vault and session (live-checks §2.5 now names it); the Codex network-secret guide.
- **2026-11-30, agent-key caps and the hosted-agents guide (VX9; AN5 §8.1, OA §9.4).** Agent
  keys take `monthly_cap_microdollars` (create, or change on renewal; null: none): every gateway
  charge the key causes in a UTC month counts, checked and counted in the same transaction as the
  charge (`op_connector_gateway`; `joined_balances`' per-site charge now goes through it too), and
  at the cap tools answer `agent_key_cap_reached` (402) as a tool error, tools/list as a JSON-RPC
  error, with nothing charged. The dashboard sets the cap in dollars and shows each key's month
  spend. A capped call writes the record (one row, within `gateway_call`'s counts). New page
  `frontend/docs/agents.html`: which way each host connects (Managed Agents vault via `dba claude
  vault add`; Codex cloud network secret `DBA_AGENT_KEY` with `bearer_token_env_var`; OAuth for
  local clients), its code from the CI-executed `docs/samples/agent-key.sh` (key with a cap, Codex
  config, `?host=codex` policy, the gateway call, the refusal at the cap). Not yet: a live Codex
  cloud run (the network-secret details are from OpenAI's documentation as read on 2026-11-29).
- **2026-11-30, step-up scope challenges (VX6, MCP "scope challenge handling").** `/mcp`: an
  OAuth client calling a tool whose route scope it lacks gets 403 `WWW-Authenticate: Bearer
  error="insufficient_scope", scope="<granted> <needed>", resource_metadata=…` before any work
  (`src/auth/step-up.js`; `toolScope` shared with the catalog); API keys keep the tool error, since
  they cannot re-authorize. The gateway checks a site tool's actions against the connector record
  inside `op_connector_gateway`, before the charge (it used to charge and let the site refuse):
  OAuth clients get the same challenge for the gateway resource; agent keys a tool error naming
  `missing`; an action no connection can hold (subetha's `topics`, which needs a SubEtha API token)
  a tool error saying so. Found and fixed on the way: the gateway catalog doubled subetha's
  namespace (`subetha:subetha:publish`) because subetha's own catalog already prefixes it
  (`scripts/gateway-tools.mjs`). Not yet: whether Claude, ChatGPT and Codex act on the challenge
  (live-checks §1.1).
- **2026-11-30, private_key_jwt for CIMD clients (VX6; ChatGPT).** ChatGPT's live document
  names RS256 and `https://chatgpt.com/oauth/jwks.json` (one RSA key, `kid`, max-age 300) with
  `none` also supported. DBA now verifies an assertion when one is sent
  (`src/auth/client-assertion.js`, RFC 7523: iss = sub = client_id, aud the token endpoint or the
  issuer, exp at most an hour ahead, the document's alg, key by kid from a key set on the
  document's own host, cached by max-age with one refetch a minute for an unknown kid) and refuses
  a bad one with 401 `invalid_client` before the code is spent (it used to ignore any assertion).
  Decision: a refresh token issued with a verified assertion carries `k` and is refused without one
  afterwards; that makes ChatGPT's stable (non-rotating) refresh tokens useless to anyone without
  ChatGPT's key. Clients that send none are unchanged, and tokens issued before stay unbound. This
  is the one place the token endpoint fetches (only when an assertion is sent). No jti replay cache
  (an assertion lives at most an hour). Discovery does not list `private_key_jwt` yet, on purpose:
  ChatGPT may start sending assertions once it does, and a mismatch would break every ChatGPT
  connection, so it is added only after a live check shows a real assertion verifies (log one
  from the Worker first). Not yet: that check (live-checks §1.1).
- **2026-11-30, the agent-browser rule on the siblings (VX13).** hashbin `1ab0c13`, cronly
  `afef252`, subetha `322ecbc`: the same detection as DBA (Web Bot Auth headers or a Cloudflare
  verified-bot mark; nothing fetched) refuses each site's sensitive routes with 403
  `agent_not_allowed` before any sign-in check. hashbin: `sensitive: true` in `API_ROUTES` (API
  keys, app approval and settings, account links, deposits, download budgets, account settings and
  deletion) and every admin change. cronly: API keys, DBA links, job credentials
  (`/api/jobs/:name/dba…`), secrets, adopting jobs, deposits. subetha: sign-in, account settings,
  API tokens, device enrolment, DBA links, delivery endpoints, Slack bindings, ingest sources, push
  credentials, deposits. Revoking and deleting stay open everywhere. Decision: the siblings refuse
  agent-started deposits outright rather than capping them as DBA does (the cap needs a ledger
  counter each site would have to add). cronly had someone's uncommitted job-access work in its
  tree; only this change was committed.
- **2026-11-30, Power Platform connectors (VX8, MS8 §13.2).** `scripts/plugin-builds.mjs` also
  writes `packages/plugin/dist/power-platform/<server>/` (`apiDefinition.swagger.json`,
  `apiProperties.json`) for the gateway, DBA's `/mcp` and each site's `/mcp`: an OpenAPI 2.0 MCP
  connector (`x-ms-agentic-protocol: mcp-streamable-1.0`) signing in through DBA with the generic
  OAuth 2.0 provider (`redirectMode: GlobalPerConnector`, which the power-platform preset
  accepts), for `pac connector create`. Power Platform's generic provider sends no `resource`, so
  a registered client may now name its own (`resource` on `POST /api/v1/oauth-clients`, one of
  the listed endpoints' resources; signed into the stateless client as `res`): `/authorize` and
  the consent page use it when the request names none, and a request that names one still gets
  that one. Dashboard: **Connects to** on the register form. Decisions: one connector per server
  (as the plan says), MCP only, no per-site REST connectors from the OpenAPI yet (MCP connectors
  serve Copilot Studio and agent flows; REST actions for classic flows are a later pass); the
  definitions ask for no scopes, so a connection gets the read-only defaults unless the maker adds
  actions on the Security tab. Not yet: the import and a sign-in (live-checks §1.4; whether the
  generic provider sends PKCE, which DBA requires), webhook triggers through subetha, the
  certified-connector submission (D32).
- **2026-11-30, sibling audit rows name the agent (VX13).** cronly `3f77efb`: `authenticate`
  adds `via` (the agent's claimed name) for agent traffic, and definition changes (PUT/DELETE,
  config imports, job toggles, applied proposals) store it in their `audit:` row. subetha
  `25b4bc1`: the agent middleware runs the request in an AsyncLocalStorage context (as DBA's
  `request-context.js`), and `audit()` adds `detail.via` to every row written meanwhile. hashbin
  needs nothing: its audit log records only admin changes, which agents are already refused.
  cronly's uncommitted job-access work again left alone (tested against HEAD with only this
  change).
- **2026-11-30, agent keys trade for site tokens (VX9).** `POST /api/v1/agent-keys/exchange`
  (`agentKeyExchange` in `src/api/gateway.js`; PUBLIC, the key authenticates itself as at the
  gateway): `Authorization: Bearer dbag_…` and `{ site }` or `{ resource }` (the site's MCP URL)
  return the connector token an OAuth connector refreshes into (an hour, that site's actions only,
  the key's record and status bit), for the site's own `/mcp`. Charged `token` (9 µ$, already
  settled, so it works in production now while `gateway_call` waits on D37) through
  `op_connector_gateway`, so the key's monthly cap counts it; a site the key does not reach is 403
  `site_not_connected`, free. Measured within `token`'s counts. This closes "sites accepting
  `dbag_` directly" without a sibling pass: the sites already accept connector tokens on `/mcp`
  (AN2), so no introspection is needed. The hosted-agents page and `docs/samples/agent-key.sh`
  (CI) show it. Decisions: an hour like OAuth connector tokens rather than the gateway's five
  minutes (revocation reaches it through the status list either way); MCP only, since the sites
  refuse connector tokens elsewhere.
- **2026-12-01, wave-0 proof on the four-site stack (VX14; VX5, VX6, VX11).**
  `docs/samples/joined-vendors.mjs`, run by `npm run test:joined` (so in CI) after the J9 samples.
  `scripts/dev-joined.mjs` starts the fake vendors of `scripts/sample-vendors.mjs` and hands them to
  DBA (`LOCAL_VENDOR_ORIGIN`, now also used for Client ID Metadata Documents through
  `localVendorFetch`, so the fake Claude and ChatGPT documents are served locally) and to Subetha
  (`LOCAL_CHAT_ORIGIN`, subetha `29da850`: chat-format deliveries go to `<origin>/<host><path>?<query>`
  in local mode only, at a separate loopback origin, for an address that already passed the host
  check). The fake vendor server now also records chat webhook posts (`/_sample/chat`). The sample:
  a GitHub trust policy whose job, with no stored secret, publishes to Hashbin, schedules an hourly
  Cronly check (`cronly:change`), and publishes to a Subetha topic that delivers to a Teams Workflows
  URL (Adaptive Card) and a Google Chat webhook (query secrets intact), with another topic refused;
  then fake Claude and ChatGPT clients consent once for Hashbin with Cronly and Subetha ticked, list
  tools on each site's own `/mcp`, are refused with a token for another site, consent once to the
  gateway and call each site's default read through it, and connect DBA's own `/mcp`. Decisions:
  "one consent for all four sites" is one for the three siblings (a connector record) plus DBA's
  own MCP server, which is not a connector site; the gateway is the one-consent form for all of
  them. Chat deliveries are matched on a plain id because Subetha escapes markdown characters
  (base64url cids contain `_`). Not yet: the same against real Teams and Google Chat
  (live-checks), and the ChatGPT client sending a private_key_jwt assertion (the fake sends none).
- **2026-12-01, D37 settled.** The owner approved the family prices as proposed (`trust_change`
  100 µ$, `link_token` 20, `workload_exchange` 100, `identity_exchange` 20, `gateway_call` 20,
  `broker_fee` 20, `provenance_sign` 10). The `d37_prices` flag now defaults on, as `group_gates`
  did after its price was approved, so pushing turns the routes on in production; `DBA_PROVIDER_FLAGS`
  `{"d37_prices":false}` takes them all off. The live checks of docs/ops/live-checks.md §2 can run.
- **2026-12-01, mixed link spend (VX10).** Token handouts and model calls now preserve both
  per-operation counters in the link's monthly spend row. Previously each kind's next charge
  dropped the other kind's counter, although the total fees and call count stayed correct.
  An API regression interleaves both operations and checks the single-link and list views.
- **2026-12-01, link monthly caps (VX2/VX10).** Create links with
  `monthly_cap_microdollars` (1–1,000,000,000; absent/null: unlimited); change it with
  `PATCH /api/v1/links/:id` (`links:write`, recent sign-in, `trust_change`, refused to agent
  browsers). The cap counts DBA token handouts and broker fees together, excluding the one-time
  trust-change fees and usage billed by the vendor. Check before exchange and again in the charge
  transaction; concurrent exchanges cannot overspend, and deletion or a lowered cap during an
  exchange cannot leak the token or charge the account. `link_cap_reached` is 402, free. Spend is
  preserved on cap edits; `at_limit` is a derived view of a healthy link whose remaining cap
  cannot fund another call, so a UTC month rollover restores it without an alarm. Verification
  never resets spend; raising a cap never revives a vendor-refused link. The Provider links page
  sets, shows, edits and removes caps; OpenAPI documents each link route separately to avoid
  repeating the whole lifecycle. API tests cover interleaved token/model use, rollover, concurrent
  exchanges and edits/deletion in flight; browser test covers create/edit/remove; measured cap
  edits fit `trust_change`, including month rollover and later compaction. **Left:** link lifecycle
  J7 events (`<vendor>.link_failed`/`.link_limited`); vendor usage and vendor-side budget signals
  are not counted by these DBA fee caps.
- **Next (VX7)**: G6 roster adapters (wave 2). **Next (VX6/AN10, VX8)**: live round trips with
  Claude (EMA, the gateway); validating the plugin builds with each vendor's tools.
- **Next (other)**: a live round trip with Claude; a live `setup-dba` run.

- **2026-12-01, link lifecycle vocabulary and consent (VX2/VX14).** The eight
  `<provider>.link_failed` / `.link_limited` types for Anthropic, OpenAI, Microsoft and Google are
  site-event types in the spec and all three verifiers. `devicebasedauth.org` is a selectable
  event source on Sites, requiring only the linked Subetha destination (no DBA self-link).
  Sibling-source validation and the public audience-owner token endpoint remain unchanged;
  consent changes never send a webhook back to DBA itself. Producer/outbox and delivery follow.

- **2026-12-01, link lifecycle producer and delivery (VX2).** Link verification and exchange
  failures (excluding initial Azure propagation), unsafe probes and monthly fee-cap transitions
  stage selected DBA events atomically with the link change. Failure episodes coalesce until
  recovery; an unsafe rule remains a distinct fact. The last paid token/model call, a lowered
  cap, or first verification into a capped state sends the limit notice; later cap refusals stay
  free. The `provider_event` family is 17 µ$ (D37 floor 17), separately prepaid on staging, outside
  the link's token/broker fee cap. No selected type, insufficient credit, or a full queue means no
  event or event charge; it never blocks the original operation. Responses itemize an event fee
  when present (broker: DBA-Event-Cost-Microdollars). The outbox is bounded to 50, ten per alarm,
  two attempts a minute apart, ten-minute retention, stable event/idempotency id and fresh signed
  time/token; consent is pinned to the original record and checked on each attempt. Replacing or
  withdrawing consent never reroutes queued events to a new topic. Existing security push notices
  remain. Costs measured across day/month rollover, retries and cleanup. **Next:** real joined-stack
  delivery proof, and vendor-side limit signals (a DBA fee cap does not reveal vendor usage).

- **2026-12-01, broker-side failure and limit signals (VX2/VX10).** HTTP 401/403 from the
  model vendor marks the link needs_attention and emits a selected authorization_refused
  failure; 429 reports vendor_429, with Retry-After forwarded, separately from a DBA fee cap.
  Repeated vendor-limit notices coalesce for the bounded Retry-After notification window; success
  or verification re-arms them. No vendor bill or spend cap is inferred from a rate/quota error,
  and the broker does not retry. State, cached tokens and delayed broker answers are pinned to a
  verification generation; deletion or re-verification prevents an old response from failing a
  newly working link. The optional event fee remains separate and itemized. Recording results
  fits the existing 20 µ$ broker fee (updated floor 20). Vendor calls now honor the local fake
  mapping, so local broker tests never call a real model host. Real joined-stack proof is in
  `docs/samples/joined-link-events.mjs`, run by `npm run test:joined` (CI): exact-subject Google
  link, a DBA cap event, a vendor 429 event, a vendor authorization failure, all verified as
  DBA-signed messages on Subetha, then no event/fee after withdrawal.

- **2026-12-01, credential spend limits on the broker (VX10, for cronly `ai`).** A device
  credential whose usable `dba:models:invoke` grants all carry `limits.spend_usd_per_month` now has
  the broker fees it pays capped per UTC month (the most generous usable grant applies; `dba:session`
  grants count as usable). Checked before the link exchange and again inside the charge
  transaction, so concurrent calls cannot overspend; the month's spend is kept on the credential
  record (`broker_spend`) and ages out with it. `credential_budget_reached` is 402 and free. Vendor
  usage stays the link owner's bill and is not counted. This is what lets a cronly job credential
  (whose grants always carry a finite budget) call the broker. **Next:** cronly accepts
  `devicebasedauth.org` job grants (`dba:models:invoke` only) and the `ai` action on top of it.

- **2026-12-01, cronly `ai` action (VX10 site feature).** Cronly job credentials may now name the
  `devicebasedauth.org` audience, restricted to `dba:models:invoke` with models as resources. An
  action `{type:'ai', provider: anthropic|openai|google, model, prompt, system?, max_tokens ≤ 8192,
  output_schema?, link?, timeout_seconds ≤ 60}` posts the family's own body to the broker with the
  job's credential and DPoP proof (the job-proof path and 20 µ$ surcharge unchanged; answers capped
  at 256 KiB so the run price holds). Prompts refuse `secret.*` and `input.*`; the run input goes as
  a separate block labelled as data. With `output_schema` the vendor's structured output is
  requested (`output_config.format`, `text.format`, `responseSchema`) and the answer is checked in
  cronly; refusals, `max_tokens` cut-offs and broker refusals fail the run with their code. Local
  joined mode maps devicebasedauth.org to a loopback `DBA_ISSUER`. Editor and job-access form
  support it. Proved on the real four-site stack by `docs/samples/joined-ai.mjs` (`npm run test:joined`,
  CI, cronly re-pinned): a job enrolls for `gemini/<model>`, the owner approves it on DBA, and the run
  calls the fake Vertex model through a Google link with schema-checked JSON output, the input as a
  data block and exactly one `broker_fee`. **Next:** a run against a real link (live-checks);
  `agent_session` once the broker has a sessions adapter (Managed Agents through an Anthropic link).

- **2026-12-01, Managed Agents sessions on the broker (VX10 sessions adapter).** `POST
  /api/v1/claude/sessions` starts a session of one of the user's own agents through an Anthropic
  link's `agents` operation (family `claude-agents`; Vertex and Foundry do not serve it);
  `GET …/:id` and `GET …/:id/events` (`limit`, `page` only) read it through the same link and
  grant, remembered 30 days like background responses. Access is `models:invoke`, a device grant
  naming agents as resources (`claude-agents/agent_…`); model grants do not reach agents. Per-session
  agent overrides, `vault_ids`, `resources` and unknown members are refused before any charge;
  `initial_events` only `user.message`/`user.define_outcome`; `budget` passed through. Each call is
  one `broker_fee`, capped by credential and link caps as other broker calls. The OpenAPI file now
  shares its `dry_run` and `Idempotency-Key` parameters as components (it had reached its 256 KiB
  limit). Anthropic links stay behind `anthropic_wif` until the live check.

- **2026-12-01, cronly `agent_session` (VX10 site feature).** `{type:'agent_session', provider:
  anthropic, agent, agent_version?, environment_id, prompt, outcome_rubric?, budget_cents?, wait,
  timeout_seconds ≤ 60, link?}` starts the session through `/api/v1/claude/sessions` with the job
  credential (input as a data block; a rubric makes the prompt a `user.define_outcome`); with
  `wait` it polls within the run's six signed requests and maps idle/end_turn to success and
  requires_action, budget_reached, session errors and still-running to failure. Output JSON
  `{session_id, status, stop_reason, message}`. Proved by `verifyJoinedAgentSession` in
  `docs/samples/joined-ai.mjs` (fake Anthropic STS and Sessions API; local DBA runs with
  `anthropic_wif` on). The joined samples now check exact fees from DBA's cost headers, since
  earlier samples' background cleanup can move the balance. **Next:** live check with a real
  Anthropic link (AN12); OpenAI Agents API sessions after its re-check; long sessions finishing on
  Anthropic's `session.*` webhooks through Subetha ingest (AN §13.2) instead of polling.

- **2026-12-01, subetha topic transforms (VX10 site feature).** Subetha topics can have a model
  summarize, translate or classify (tag and priority) every unsigned, unencrypted message before
  delivery: `PUT /v1/transforms?topic=…`, approve on DBA, `POST /v1/transforms/finish`. Decisions:
  each topic gets its own DBA credential (cronly's per-job pattern, made per topic) through DBA's
  existing interactive enrollment with `requested_by: https://subetha.us`, `revocation_observers:
  ["subetha.us"]` and the owner's linked DBA account pinned, for exactly one model resource with a
  monthly `spend_usd_per_month` that the broker enforces; no DBA change was needed. Subetha seals
  the key and credential in D1 (`TRANSFORM_KEYS_SECRET`; without it transforms answer 503 outside
  local), renews daily a week before expiry, checks revocation before each call and revokes on
  removal or topic deletion. TopicDO keeps only the public summary and hands the finalized envelope
  back to the publish path, so other topics pay nothing extra; the model gets the message as a
  labelled data block and must answer a fixed JSON schema. Failure delivers the original tagged
  `transform-failed`, or refuses (503) with `on_failure: "reject"`. Subetha prices `transform` 12 µ$
  and `transform_setup` 20 µ$; the broker fee and model are on DBA and the link. Signed and E2EE
  messages are never transformed. Proved by `verifyJoinedTransform` in `docs/samples/joined-ai.mjs`
  (real DBA enrollment, approval, broker; fake Google STS and Vertex, which now answer any schema).
  **Next:** hashbin publish-time steps on the same pattern; subetha moderation screening and the
  `ask` tool; `route` transforms (forward to another topic) once fan-out billing across topics is
  designed.

- **2026-12-01, hashbin publish steps (VX10 site feature).** A publisher sets up `PUT /api/steps`
  (provider, model, steps from `summary`, `alt_text`, `translation`, `metadata`), approves on DBA,
  calls `POST /api/steps/finish`, then runs `POST /api/content/:cid/steps` on content they
  published (1¢ per step, 1¢ per setup step). Decisions: one DBA credential per **account** (not
  per upload), same enrollment shape as subetha's but without a revocation observer, since DBA's
  `enrollmentObservers` admits only cronly and subetha; hashbin checks the status list before every
  run instead, so no DBA change was needed. Hashbin has no cron index of accounts, so the
  credential renews when steps run in its last week; one unused past its lifetime needs approving
  again. Content is immutable, so results are notes kept in the publisher's profile and shown at
  public `GET /api/content/:cid/notes` (unless `public: false`), attributed to the publisher's
  chosen model. Images go inline (≤ 700 KB, inside the broker's 1 MiB body), text up to 64 KB.
  Proved by `verifyJoinedPublishSteps` in `docs/samples/joined-ai.mjs` (the fake Vertex now answers
  arrays too). **Next:** set `STEPS_KEYS_SECRET` (hashbin) and `TRANSFORM_KEYS_SECRET` (subetha) in
  production; show notes on hashbin's content page; optional automatic steps at upload; dispute
  triage on the broker with operator payment (waits on operator payers, wave 2).

