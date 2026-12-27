# Anthropic and Claude in composite solutions — plan

task B13; decisions D24 and D26 (prices: D37). It spans DBA, `hashbin.org`, `cronly` and
`subetha`, checked out side by side; each sibling records its part in its own TASKS.md. It
builds on B11 ([joined_accounts.md](joined_accounts.md): J2 service credentials, J5 app
manifests, J6 job credentials, J7 events, J8 conventions) and S12 (DBA's OAuth-protected MCP
server). [openai_integration.md](openai_integration.md) (B14),
[microsoft_integration.md](microsoft_integration.md) (B15) and
[google_integration.md](google_integration.md) (B16) reuse most of it (each plan's §5).

**Shared pieces** are designed in [vendor_integrations.md](vendor_integrations.md) (B17, D36),
which wins where the two differ: AN1 → VX6, AN2–AN4 → VX8, AN5 → VX9, AN6 → VX2, AN7 and AN8 →
VX10, AN9 → VX4 and VX10, AN10 → VX6 and VX7, AN11 → VX12, AN12 → VX14. Almost all of this plan
was built as those shared pieces, so [vendor_integrations.md](vendor_integrations.md) §9 holds the detail. The owner's live
checks are in [docs/ops/live-checks.md](../docs/ops/live-checks.md).

Anthropic product facts were last checked on 2026-11-29; several are **beta** (marked). Re-check
one before relying on it.

## 1. Goal

Someone with an Anthropic account (a claude.ai plan, a Claude Console organization, or both)
should be able to build one solution out of Claude and the four sites without pasting long-lived
secrets anywhere, with one consent per solution, one place to see and revoke everything, and spend
bounded by DBA grants on our side and by Anthropic's own caps on theirs. Typical solutions:

1. **Claude apps use the sites.** In claude.ai, Claude Desktop, mobile, Cowork, Claude Code and
   Claude Tag, a person adds the sites as connectors and asks Claude to publish to hashbin,
   schedule with cronly, notify through subetha and manage DBA credentials.
2. **Agents use the sites.** Claude Managed Agents, the Claude Agent SDK and Messages API agents
   reach the four sites with narrow, revocable DBA credentials, never a pasted API key.
3. **Sites call Claude.** A cronly job, a subetha handler or a hashbin publish step runs Claude,
   billed to the user's own Anthropic organization where possible and to their prepaid µ$ balance
   otherwise.
4. **Events flow both ways.** A site event starts a Claude agent session in the user's own
   organization; Anthropic's notifications (session finished, vault changed) become site events
   that subetha delivers and cronly reacts to.
5. **Artifacts and documents get more capabilities.** Pages and documents that Claude produces can
   use the sites live from inside Claude, and can be republished on hashbin as enhanced versions
   with capabilities a claude.ai artifact cannot have (own domain, server-side storage, schedules,
   push notifications, device-bound access, provenance).

## 2. Owner decisions (D24)

| Question | Choice |
|----------|--------|
| Who pays for Claude tokens when a site runs Claude | **Linked billing first, µ$ fallback.** DBA registers one Claude Platform OAuth app; a user links their Console organization once and usage they direct bills to that organization at its own rates. Users without an eligible organization, and calls Linked billing cannot bill (Managed Agents, Batches, billable code execution), are paid by the operator and charged in µ$ from the user's balance, only when the user's grant allows the fallback. claude.ai subscription logins are never used (§4.6). |
| How the sites appear in Claude apps | **Both**: each site keeps its own MCP server, all four use DBA as their OAuth authorization server, **and** DBA offers one gateway connector exposing all four sites' tools. A plugin bundles them with skills. |
| First phases | All five scenarios in §1, plus facilities for enhancing and republishing Claude-made artifacts and documents. Order in §15. |
| Anthropic identity | **A linked identity on the DBA hub**, as GitHub is (D21): a Claude organization can be linked to a DBA account, DBA accepts Claude-issued and IdP-issued identity assertions for auto-connect (Enterprise Managed Auth), and grants may require "member of linked Claude organization X". Sign-in to DBA itself stays Clerk/DBA. |

## 3. Where it stands

Built in DBA and the siblings, proved against fakes and on the joined local stack, but **not yet
used with a real Claude client or Anthropic organization**. Flags: `anthropic_wif` (AN6 links),
`operator_payers` (operator-paid Claude, AN7), `anthropic_linked_billing` (AN7, built behind the
flag; waits on D26). Most live steps wait on the Anthropic registrations (D26).

| ID | State | Left |
|----|-------|------|
| AN1 | Built: CIMD and known clients (Claude, Claude Code), loopback and Claude redirects, `offline_access`, multiple resources, connector records, confidential DCR and hand-registered clients, step-up scope challenges | Live check with Claude (live-checks §1.1) |
| AN2 | Built: hashbin, cronly and subetha accept DBA connector tokens on `/mcp` with DBA in their metadata; tool annotations from the `dba-tools/1` catalogs | Live check |
| AN3 | Built: gateway `/mcp/all` with `joined_balances`, `explain_setup`, `quote_plan` (J8 dry runs over MCP, spec/conventions.md: hashbin, subetha `publish`, cronly `run_job`/`prose_to_cron`) and MCP tasks (`params.task`, `tasks/get`, `tasks/result`, `tasks/list`, `tasks/cancel`) | Live check (§2.5) |
| AN4 | Built: plugin source in `packages/plugin/` with a gateway-only Claude build, six shared skills, `scripts/publish-skills.mjs`, `.mcpb` extension over `dba mcp`, review ZIPs, MCP Apps (`balance-card`, `quote-card`, `approval-status`, `cronly-timeline`, `hashbin-preview` on `ui.devicebasedauth.org`) | Directory submissions (D26); live check |
| AN5 | Built: agent keys `dbag_`, `dba claude vault add`, permission policies, recipes in `frontend/docs/agents.html` | Live runs of a vault and an agent key |
| AN6 | Built: workload issuer and Anthropic links (behind `anthropic_wif`) | Live check (§2.3) |
| AN7 | Built behind flags: broker `POST /api/v1/claude/messages` with `linked` (Linked billing, `/api/v1/claude/linked-billing*`, `require_zdr`, behind `anthropic_linked_billing`), `link`, and operator `balance` (`operator_payers`) payers | D26 OAuth app & Linked Billing beta terms; live checks |
| AN8 | Mostly: Anthropic Message Batches on the broker (`GET|POST /api/v1/claude/batches`, `GET /api/v1/claude/batches/:id`, `POST /api/v1/claude/batches/:id/cancel`), cronly `ai` and `agent_session` actions, subetha transforms and `ask`, hashbin publish steps, all on the broker | Live runs (cronly prose moved onto the broker with per-account prose access, cronly 1beaac8, 2026-12-14) |
| AN9 | Built: Managed Agents sessions (`/api/v1/claude/sessions`), Anthropic webhooks through subetha's ingest finishing long sessions, `GET /api/v1/claude/usage` and link spend rows | Live check |
| AN10 | Built behind flags: ID-JAG from registered EMA issuers, EMA express setup, `require.claude_org`, Claude sign-in link (`anthropic_signin`) and org-identity link via Linked billing | D26 OAuth app registration, self-serve since the beta ([steps](../docs/ops/vendor-settings.md#turning-on-link-claude)); live EMA check (§2.5) |
| AN11 | Built: `claude.artifact`/`claude.file` provenance, Anthropic Files API on the broker (`GET/DELETE /api/v1/claude/files*`, `GET /api/v1/claude/files/:id/content` with `DBA-Content-SHA256`, §12.3), hashbin statements, `enhance-for-hashbin` skill, `dba enhance-check`, living documents | Live runs |
| AN12 | Built: fakes, vectors and joined-stack proofs alongside each phase | The live checks above |

## 4. Anthropic capabilities considered

"Phase" points at §15. Beta items are marked β.

### 4.1 Claude apps and connectors

| Capability | Use in composite solutions | Phase |
|------------|---------------------------|-------|
| Remote MCP connectors (claude.ai, Desktop, mobile, Cowork, Claude Code share one connector infrastructure); custom connectors added by URL | The four sites and the gateway as connectors (§5, §6) | AN1–AN3 |
| Claude's OAuth client: DCR, **Client ID Metadata Documents** (preferred for busy servers), PKCE S256, `offline_access`, callback `https://claude.ai/api/mcp/auth_callback`, Claude Code loopback on any port, 10 s/30 s endpoint deadlines | DBA's authorization server meets each (§5.1) | AN1 |
| Lazy authentication | Free, read-only tools (quotes, cron explanation, credential inspection, public hashbin reads) work before sign-in | AN2 |
| Enterprise Managed Auth (auto-connect; ID-JAG assertions over the JWT bearer grant, issued by the customer's IdP or by Claude β; express admin setup with `ema_issuer:manage`) | Claude identity on DBA (§10) | AN10 |
| Static header credentials β | Not used: per-organization keys cannot identify the person; OAuth instead | — |
| Tool annotations, ~150,000-character results, 240 s tool timeout, MCP tasks for long jobs | Annotate every tool; page large results; long publishes and runs become tasks (§6.2) | AN2 |
| File transfers β | Uploading files to hashbin from a conversation without base64 in tool input (§12) | AN11 |
| **MCP Apps** (interactive UI in the conversation, side panel, app tools, embedded sites) | Balance and quote cards, cronly run timelines, hashbin previews, approval status (§7.3) | AN4 |
| Connectors Directory (review, Community/Verified labels) | List DBA and the sites after AN2 (D26) | AN4 |
| **Plugins** (connectors + skills + hooks, shareable and org-wide) and **Skills** | One plugin with the five connectors and composite-solution skills (§7) | AN4 |
| Desktop extensions (MCPB) | A local `dba` extension holding a device key in the OS keychain: the one path where DPoP device credentials work inside Claude Desktop (§7.2) | AN4 |
| **Artifacts**: connector calls from the page (viewer's own connection), personal/shared storage, AI-powered pages billed to the viewer's plan, file downloads, comments, templates (Claude Docs, Sheets, Design), Compliance API listing and export | §12 | AN11 |
| Claude Tag (Slack): org connectors, personal connectors in channels, routines, spend limits, federated access to an authorization server | Works through the same connectors; add a guide | AN4 |
| Claude Code: `claude mcp add`, plugins, hooks, scheduled tasks/routines, GitHub Action, headless `-p` | Docs and skills; the CLI device path for headless runs (§8.3) | AN4, AN5 |
| Claude in Chrome, Claude Science | Nothing specific: they use connectors where supported | — |
| Claude for Microsoft 365; Claude models inside Microsoft 365 Copilot and Copilot Studio | Claude reads M365 data through Anthropic's own connector; the sites act on M365 through B15's grants and reach Copilot through B15's app package (B15 §10) | B15 |

### 4.2 Claude Platform (API)

| Capability | Use | Phase |
|------------|-----|-------|
| Messages API: structured outputs, strict tools, prompt caching, effort, citations, server-side refusal fallbacks β | The Claude broker for site features (§11) | AN7–AN8 |
| **MCP connector** β (Anthropic connects to remote MCP servers from a Messages request) | API agents use the four sites with a connector access token (§8.2) | AN5 |
| Agent Skills API (custom skills uploaded per workspace) | The same skills as the plugin, uploadable for API and Managed Agents use (§7.1) | AN4 |
| Files API; code execution and pre-built document skills | Claude-made `.docx/.pptx/.xlsx/.pdf` published to hashbin with provenance (§12.3) | AN11 |
| Message Batches | Cheap bulk work (hashbin backfills); cannot be linked-billed, so µ$ or the user's own organization only | AN8 |
| Web search/fetch, memory tool, advisor, tool search | Available to broker callers through their own tool lists; nothing site-specific | — |
| Models API; Usage and Cost Analytics β; OpenTelemetry API tracing β | Model allow-lists in grants; the user's Claude spend beside site balances (§13.3) | AN7, AN9 |

### 4.3 Claude Managed Agents β

| Capability | Use | Phase |
|------------|-----|-------|
| Agents, environments, sessions, MCP servers on agents | Agents call the sites (§8.1) | AN5 |
| **Vaults**: `mcp_oauth` (auto-refreshed with the refresh-token grant), `static_bearer`, `environment_variable` (substituted at egress, headers and body only) | How agents hold DBA access (§8.1) | AN5 |
| Permission policies (`always_allow` / `always_ask` / `auto`) | Recommended policy per tool (§8.1) | AN5 |
| Session budgets | Paired with DBA spend caps | AN5 |
| **Scheduled deployments** | Overlap with cronly; cronly can start sessions when it needs site triggers, joins, retries or µ$ billing (§13.1) | AN9 |
| Outcomes, multiagent workflows, memory stores, GitHub access | Used by agents as they wish; GitHub access links to B12 | — |
| **Webhooks** (thin, signed `webhook-*` headers, registered in the Console only) | Into subetha as site events (§13.2) | AN9 |
| Self-hosted sandboxes; MCP tunnels | Self-hosted workers can hold a DPoP device key (§8.3); tunnels not needed (the sites are public) | AN5 |

### 4.4 Identity, billing and administration

| Capability | Use | Phase |
|------------|-----|-------|
| **Claude Platform OAuth** β (`auth.claude.com`, PAR + PKCE, client authentication by a WIF-signed client assertion, no client secrets) | DBA's operator OAuth app (§11.1) | AN7 |
| **Linked billing** β (`billing:attribution` + `offline_access`; user profiles `uprof_`; connections `ocon_`; `anthropic-user-profile-id` header + `billing_policy.bill_to: "user_profile"`; beta `user-profiles-billing-2026-10-01`; customer spend caps; Messages and `/v1/chat/completions` only) | Sites run Claude billed to the user's organization (§11) | AN7 |
| **Workload Identity Federation** (any OIDC issuer; federation issuers and rules; service accounts; SDKs exchange automatically) | (a) DBA authenticates its OAuth app; (b) a user's organization trusts DBA to act for their DBA account, with no stored Anthropic key (§9) | AN6 |
| Admin API, service accounts, spend limits, workspaces | Documented setup for (b); spend limits as the Anthropic-side cap | AN6 |
| API keys; `ant auth login` (developer OAuth into the Console) | Never stored by DBA; the CLI may use the user's own `ant` sign-in on their machine to finish setup steps (§9.3) | AN6 |
| Microsoft Foundry | Claude billed to the user's Azure subscription through an Azure link (B15 §16) | B15 MS11 |
| Vertex AI | Claude billed to the user's Google Cloud project through a Google link (B16 §17) | B16 GO13 |
| Bedrock, Claude Platform on AWS | Out of scope for v1 (Linked billing and WIF trust are first-party); the broker keys everything by provider so they can be added | later |

### 4.5 Claude Agent SDK

Runs on the user's infrastructure with the Claude Code tool set and MCP. It reaches the sites as
any program does: the `dba` CLI's device credential (DPoP) or an MCP connection with a connector
token (§8.3). Its own Claude credential is the user's API key or WIF, never ours.

### 4.6 Not used

- **claude.ai subscription credentials** (Free, Pro, Max, Ultra, Team plan logins). Anthropic does
  not allow third parties to offer claude.ai login or use plan limits for their products. Nothing
  here asks for, proxies or stores them. The monthly API credits of Max/Ultra/Team plans also
  cannot pay Linked billing requests.
- **Customer ZDR/HIPAA/CMEK coverage** through Linked billing: requests billed to a customer still
  run in the operator's organization under its retention. The broker refuses Linked billing for
  users who say they need those (§11.4).

## 5. DBA as the authorization server for every Claude connector (AN1, AN2)

### 5.1 What DBA's authorization server adds (AN1)

S12 already has discovery, DCR, PKCE and resource binding. For Claude's client:

- **CIMD**: advertise `client_id_metadata_document_supported: true` and keep `none` in
  `token_endpoint_auth_methods_supported`. Accept an `https` URL as `client_id`: fetch the
  document (size cap, 5 s timeout, cache by HTTP headers, private addresses refused like cronly's
  destination blocklist), require `client_id` in it to equal its URL, and use its `redirect_uris`.
  Keep DCR for clients without CIMD; DCR also issues a hashed, rotatable `client_secret` when
  asked, and users may register confidential clients by hand (Microsoft clients need both, B15
  §10.1). `private_key_jwt` is accepted from CIMD clients that publish keys (ChatGPT, B14).
- **Redirects**: allow `https://claude.ai/api/mcp/auth_callback`; match loopback redirects for
  both `localhost` and `127.0.0.1` with the port ignored (Claude Code). The consent page shows the
  redirect host prominently and warns when it is loopback-only (MCP spec).
- **Scopes**: list `offline_access` in `scopes_supported` so Claude asks for refresh tokens; put a
  `scope` parameter in the `401` `WWW-Authenticate` header for tools that need more than the
  read-only default (step-up).
- **Token endpoint**: form-urlencoded bodies, `invalid_grant` for any dead refresh token, rotate
  refresh tokens and return the new one in the same response, answer within the 10 s/30 s limits
  (no subrequests on the hot path), `iss` on every redirect (RFC 9207) with
  `authorization_response_iss_parameter_supported: true`.
- **Multiple resources.** Accept `resource` values for each site's MCP URL
  (`https://hashbin.org/mcp`, `https://cronly.org/mcp`, `https://subetha.us/mcp`, and DBA's own),
  read from the registry's site entries (J8 discovery), and the gateway (§6). The access token's
  `aud` is exactly that resource.

### 5.2 Connector records

Each consent creates or extends a **connector record** in the user's AccountDO, generalising S12's
"API key of kind oauth": `kind: "connector"`, the OAuth client (CIMD URL or `dbamcp_` id) and its
display name ("Claude", "Claude Code"), grants per audience in the ordinary grant language
(actions, resources, `limits.spend_usd_per_month`, gates), an optional app manifest (J5), a
status-list bit, and its refresh-token family. It has no device key, like J2's service
credentials, and is listed on the dashboard as "Claude (claude.ai) — 4 sites" with one Revoke.

- **One consent for all four.** The consent page for the first site offers the other three on
  the same screen (each pre-filled read-only, each with its own budget). Later OAuth flows from the
  same client whose resource the record already covers complete without a second consent while the
  user has a recent sign-in; otherwise they show only what is new.
- **Bearer, not DPoP.** Claude's client cannot make DPoP proofs, so connector tokens are bearer
  tokens. Compensations: 1 h lifetime, one audience, revocation through the status list (and B1
  webhooks), per-audience spend caps, write tools behind gates when the grant asks (§5.4), rotating
  refresh tokens with reuse detection, and no connector token is accepted outside `/mcp` routes
  unless the site opts in.
- **Token format.** `at+jwt` (ES256, DBA issuer key) with `aud` = the site's MCP URL, `acct`,
  `client_id`, `scope`, the grants for that audience, `status` and `svc: "connector"` (J2's claim),
  so each site verifies offline with the vendored verify library and its existing DBA cache. Spec
  and vectors gain the connector token (`spec/credential.md`, all three verifiers).

### 5.3 Each site as a DBA-protected connector (AN2)

Each site serves protected resource metadata naming DBA, answers `401` with `resource_metadata`,
and accepts DBA connector tokens on `/mcp` beside its existing credentials (hashbin keeps its own
OAuth for existing apps, cronly its API keys, subetha its `se_` tokens and per-client daily cap).
It maps the token's grants onto its scope model as it does for DBA access tokens and enforces the
spend caveat atomically. DBA's own `/mcp` has tool annotations and lazy auth for
`inspect_credential`, `evaluate_grants` and `quote`.

### 5.4 Writes, gates and prompt injection

Tool results contain untrusted content (hashbin pages, subetha messages, cronly response bodies)
that can try to steer the model. Defences, on every site:

- Annotate tools (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) so Claude
  and Managed Agents permission policies can ask the user.
- Tool descriptions say which fields are third-party content; results wrap such content in a
  labelled field instead of mixing it with instructions.
- Grants can require a gate (B7) on write actions; the tool then returns "waiting for approval on
  your DBA device" and an MCP task (or a poll tool) completes it. Gate answers are never accepted
  from a connector token (DBA's MCP already refuses them from OAuth apps).
- Spending tools (`run_job`, `publish`, `notify`) quote first; a grant may require
  `dry_run` confirmation above a threshold.

## 6. The gateway connector (AN3)

DBA serves a second MCP endpoint, `https://devicebasedauth.org/mcp/all` (its own resource), for
people who want one connector:

- **Tools are flat and real**: `hashbin_publish`, `cronly_run_job`, `subetha_publish`, … with the
  same schemas and annotations as the sites' own tools, generated at build time from each site's
  tool list (vendored JSON, checked for drift in CI). No "search then call" meta-tools: artifacts
  and Claude's tool-name checks need real names (§12.1).
- **Calls are proxied** with a 5-minute single-audience token minted from the connector record
  (the J3 pattern), so each site still sees its own audience and enforces its own caps. DBA adds
  composite tools that only make sense across sites: `joined_balances`, `quote_plan` (J's
  "composite quote" — dry runs of a planned sequence, one total) and `explain_setup` (what is
  linked, granted and missing).
- **Limits**: one response size cap below Claude's 150,000 characters; long operations become MCP
  tasks; per-call price `gateway_call` covers proxying (D37).

## 7. Plugin, skills, desktop extension and MCP Apps (AN4)

### 7.1 Plugin and skills

One plugin `devicebasedauth` in a public repository (and Anthropic's plugin directory, D26):

- `.mcp.json` with only the gateway (HTTP, OAuth through DBA). Listing the four site connectors
  too would offer every tool twice (owner's decision); a site can still be added on its own.
- Skills, each with CI-executed examples (docs samples rule): *build a composite solution*
  (choose sites, write the J5 app manifest, quote, consent); *publish to hashbin*; *schedule with
  cronly*; *notify with subetha*; *give an agent access* (§8); *link my Anthropic account* (§9,
  §11); *enhance and republish an artifact* (§12); *read my balances and spend*.
- No hooks, so the same source also builds the ChatGPT/Codex plugin (B14 §7.2), whose directory
  refuses plugins with hooks, the Microsoft 365 app package (B15 §10.1) and the Antigravity plugin and Gemini CLI extension (B16 §11.1).
- The same `SKILL.md` sources are uploaded to the Agent Skills API by a script
  (`scripts/publish-skills.mjs`, run by the user with their own credentials) for Messages and
  Managed Agents use. One source of truth; a test fails when the plugin copy drifts.
- Guides for Claude Code (`claude plugin install`, `claude mcp add --transport http`), Cowork,
  Claude Tag (org connector plus personal connectors in channels) and organization-wide rollout.

### 7.2 Desktop extension

An MCPB bundle running `dba mcp` locally: the device key stays in the OS keychain or TPM (S13),
every call carries a DPoP proof, and Claude Desktop sees the same tools. This is the strongest
path for people who want device-bound access from Claude Desktop instead of bearer connector
tokens.

### 7.3 MCP Apps

UI resources from DBA and the sites, rendered in conversation: a balance and spend card (joined
view), a quote card before spending, a cronly run timeline, a hashbin page preview, and the status
of a pending gate or enrollment. **Approvals themselves stay on devicebasedauth.org** (opened as
an external link or an embedded DBA page with its own sign-in), never inside a UI that the
conversation can script, so a prompt-injected model cannot press Approve.

## 8. Agents use the sites (AN5)

### 8.1 Managed Agents

- **MCP through vaults (preferred).** The agent lists the gateway or site MCP URLs; the user's
  vault holds an `mcp_oauth` credential for each URL. `dba claude vault add` (CLI) runs DBA's OAuth
  flow on the user's machine (CIMD client `https://devicebasedauth.org/clients/dba-cli.json`,
  loopback redirect), then writes the tokens, with the token endpoint and client id that refresh
  needs, into the vault with the user's own
  Anthropic credential (their `ant` sign-in or API key, read by the Anthropic SDK in the CLI's
  process, never sent to DBA). Anthropic refreshes the token; DBA sees an ordinary connector record
  named "Managed Agents vault <id>".
- **Environment variables.** For CLIs and scripts inside the sandbox, a new **agent key**
  (`dbag_…`): an API key bound to a connector record's grants, audiences and spend caps, sent
  verbatim as `Authorization: Bearer` so egress substitution works. DPoP cannot work here (the key
  would have to be in the sandbox). Agent keys are short-lived by default (30 days, renewable),
  listed and revocable like connectors.
- **Recommended permission policy** per tool, generated from annotations: reads `always_allow`,
  spending writes `auto`, destructive tools `always_ask`; documented with session budgets.

### 8.2 Messages API agents

The MCP connector β takes `authorization_token` per server: the agent's own backend obtains a
connector token through DBA's OAuth (as any OAuth client) and refreshes it. A sample shows the
loop with the Tool Runner and the gateway.

### 8.3 Agent SDK, Claude Code headless, self-hosted sandboxes

These run on the user's machines, so they use real device credentials: `dba enroll` once, then
either `dba mcp` (stdio MCP server with DPoP) or `dba headers` for HTTP. Fleets use enrollment
tokens (B2); CI uses GitHub OIDC workload credentials (B12 GH3). Self-hosted Managed Agents
sandboxes do the same in the worker.

## 9. DBA as an identity provider to Anthropic (AN6)

### 9.1 A separate workload issuer

WIF trusts **every** JWT an issuer signs that matches a rule. DBA's main issuer signs id_tokens
whose `aud` audience owners choose, and access tokens whose `sub` users influence. So nothing
Anthropic trusts may be signed under it. Add a dedicated issuer:

- `https://devicebasedauth.org/workload` with its own discovery document (`issuer`, `jwks_uri`)
  and its own ES256 keys (plus RS256 keys for audiences that need them: Entra, B15 §7.1) (each
  with `kid`), never used for credentials, id_tokens or access tokens,
  rotated like issuer keys (S9) with two keys published during rotation.
- It signs only what DBA's own code decides to sign: client assertions for DBA's OAuth app (§11.1)
  and per-account workload tokens (§9.2). `sub` is always DBA-generated
  (`dba:acct:<account>:link:<link id>`), `aud` exactly what the rule expects, lifetime ≤ 5 minutes,
  `jti` unique. No user-supplied value reaches any claim.

### 9.2 "Trust devicebasedauth.org" in the user's own organization

So that DBA can act for a user inside **their** Anthropic organization (start agent sessions,
read their usage) without ever holding an API key:

1. On DBA, the user creates an **Anthropic link** for their account: which organization (id),
   which workspace, what DBA may do with it (start sessions of named agents, create batches, read
   usage), a monthly cap. DBA shows the exact issuer, subject and audience to register.
2. In their Console (an `org:admin` human step, or `dba claude trust` using their own `ant auth
   login --admin` on their machine), they create a service account with the least role that works,
   a federation issuer for `https://devicebasedauth.org/workload`, and a rule whose subject match
   is **exact** (`dba:acct:<account>:link:<link id>`) targeting that service account and workspace.
   As built (2026-12-27), the Console's Connect workload makes all three, and the exchange must name
   the rule, which can only be written once the link's subject exists: the first Verify takes its id.
3. DBA verifies the link by exchanging a token and calling a harmless endpoint (Models API),
   then runs a **negative probe**: a token with a fresh random subject for the same rule target
   must be refused, or the rule is too broad and the link is refused (repeated weekly). Links are
   provider-keyed records (`provider: "anthropic"`) with a per-provider `aud` (B14 §10).
4. From then on, sites ask DBA (with a J2-style service token) for an Anthropic access token for
   that link; DBA mints the workload JWT, exchanges it at `/v1/oauth/token`, caches the result for
   its lifetime, and returns it to the calling site only for the operations the link allows. The
   access token bills the user's organization directly; Anthropic's spend limits apply.

Revocation: deleting the link on DBA stops minting at once; archiving the rule or issuer in the
Console stops it on Anthropic's side. Before building, re-read the WIF reference for rule matching
semantics, maximum token lifetime and whether a rule can pin a workspace, and write the vectors
from it.

### 9.3 What DBA never does

Store a user's Anthropic API key or Console token; ask for `org:admin` on its own behalf; mint a
workload token for a link the account does not own; let a sibling see the workload JWT (siblings
receive only the short-lived Anthropic access token, scoped by the link).

## 10. Anthropic identity on DBA (AN10)

- **Linking.** A Claude organization becomes a linked identity on a DBA account in two ways: by
  Enterprise Managed Auth setup (below), or as a side effect of Linked billing (the connection
  names the organization). Stored: the Claude issuer URL (`https://identity.anthropic.com/issuers/
  <id>`) or IdP issuer, the organization id when known, and the verified email used to match.
- **Enterprise Managed Auth.** DBA's token endpoint accepts
  `urn:ietf:params:oauth:grant-type:jwt-bearer` (advertised in `grant_types_supported`) with an
  ID-JAG assertion. Checks, in this order, rejecting with `invalid_grant`: exact issuer match
  against the account's registered issuer (full URL with path, before fetching keys); keys from
  `<iss>/.well-known/openid-configuration` → `jwks_uri` only; ES256/RS256 only; `typ`
  `oauth-id-jag+jwt`; `aud` = DBA's issuer; `client_id` claim = request `client_id`; `sub`
  present; time with ≤ 60 s skew; `jti` single use until `exp` plus the skew (fail closed); every
  `resource` it names (one or a list) is a connected site's MCP URL, and the request's is among them
  (`invalid_target` otherwise). An email that is not the account's is `access_denied`. Claude-issued
  assertions are matched by **verified email** within the account(s) that registered that issuer;
  no account is created from an assertion. No refresh token from this grant. Express admin setup:
  scope `ema_issuer:manage`, granted only to Claude's client and exact redirect, a consent page,
  `ema_setup_endpoint` with `PUT {ema_issuer}`, which makes it the only trusted issuer (others are
  added by hand on the Account page), refusal of issuers already registered elsewhere
  (`issuer_in_use`). The Account page lists trusted issuers and stops trusting one.
- **In grants.** A grant may carry `require.claude_org: "<issuer or org id>"`: the credential holds
  only while the account's link to that organization is live and was confirmed by an assertion in
  the last N days. Removal from the Claude organization stops new assertions; the access-token
  lifetime bounds lingering access, so connector tokens obtained by EMA are 15 minutes.
- **Limits.** Claude assertions carry no groups, and DBA accounts are one person's (teams are out
  of scope, B11). This gives auto-connect and an organization-membership condition, not team
  roles; group and role conditions come from the IdP itself (Entra: B15's `require.entra`).

## 11. Sites call Claude: the Claude broker (AN7, AN8)

### 11.1 DBA's OAuth app and Linked billing (AN7)

- **Registration (ops, D26).** The operator's Claude organization (paying Anthropic directly,
  prepaid or invoiced) registers one OAuth app "devicebasedauth.org", a default workspace for
  connection tokens, the operator service account, redirect `https://devicebasedauth.org/claude/
  linked`, and client authentication by WIF with issuer `https://devicebasedauth.org/workload` and a
  subject pattern matching only `dba:operator:anthropic` (named like `dba:operator:openai`,
  `dba:operator:entra` and `dba:operator:google`). Accepting the Linked Billing Beta Terms
  is an owner step.
- **Linking.** "Link your Claude organization" on the Sites page: DBA creates (once) a user profile
  for the DBA account, sends a PAR with `billing:attribution offline_access`,
  `connection_type=organization_shared`, `connection_auth_target=platform`, `user_profile_id`,
  PKCE and `state`; checks `iss=https://identity.anthropic.com/users` on return; exchanges the code;
  stores the `ocon_` id and the encrypted refresh token in AccountDO. An Admin or Billing member of
  the customer's organization must approve; they may set a spend cap there.
- **Health.** Anthropic does not announce unlinks, so DBA checks link status daily and before the
  first call after a refusal; `user_profile_billing_not_authorized` and the 402 spend-limit errors
  mark the link "needs attention" and raise a `claude.link_failed` event (J7).
- **Rules we must follow**: bill the customer only for usage they direct (never tests, evals or
  other users' work); Batches, Managed Agents and billable code execution are never linked-billed;
  disclose that requests run in the operator's organization and retention.

### 11.2 The broker

`POST /api/v1/claude/messages` on DBA, callable by siblings with a service token (J2) or by a
device/job credential (J6) holding the new audience `claude` and actions:

| Action | Grant fields |
|--------|--------------|
| `claude:messages` | `models` allow-list, `max_tokens`, `tools` allow-list (server tools off by default), `billing: ["linked", "link", "balance"]` in preference order (`link` = an Anthropic link, §9, an Azure link to Claude in Foundry, B15 §16, or a Google link to Claude on Vertex AI, B16 §17), `link` (the link id; required when more than one of the account's links can serve the model), `limits.spend_usd_per_month` |
| `claude:sessions` | Anthropic link id (§9), allowed agent ids, session budget |
| `claude:batches` | Anthropic link id or `balance`, `limits` |
| `claude:usage:read` | Anthropic link id |

For each call the broker: checks the grant; computes the maximum cost from `max_tokens` and
`count_tokens`; picks the first payer the grant allows that is usable now (a live linked
connection → `anthropic-user-profile-id` + `billing_policy: {bill_to: "user_profile"}` with the
beta header; an Anthropic link → its WIF access token, in the user's own organization; otherwise
reserve the maximum in µ$ and call as the operator); refuses with 402 if
neither is possible; never moves a refused linked request to µ$ unless `balance` is in the grant;
records tokens, payer and price on the ledger row (the site's own µ$ fee is charged regardless,
§16). Requests are forwarded with `fallbacks: "default"` for models that support it, no prompt or
output is logged or stored, and responses stream through. Grant checks, payer choice,
reservation, ledger and refusals are a provider-neutral core that B14's OpenAI adapter shares.

### 11.3 Site features on the broker (AN8)

- **cronly**: prose features moved from the operator key to the broker (done 2026-12-14: each
  account approves a cronly-held prose credential; cronly charges a flat 500 µ$ fee); a new
  provider-neutral `ai` action (provider, prompt template, input from the previous step,
  structured output schema, model, max tokens) whose result feeds later steps and can be published
  or sent; an
  `agent_session` action with `provider: anthropic` (VX10; start a Managed Agent session through
  an Anthropic link, wait or not, map the outcome to the run's result).
- **subetha**: an optional per-topic transform (summarise, classify, route, translate) before
  delivery, and an agent-facing `ask` tool that answers from a topic's recent messages.
- **hashbin**: publish-time steps (alt text, summaries, translations, metadata) the publisher opts
  into; the dispute-triage plan switches from OpenRouter to the broker with operator payment.

### 11.4 Safety and data

The broker refuses Linked billing for accounts marked "needs ZDR/HIPAA" and offers an Anthropic
link instead, whose requests run in their own organization under its terms; site content inside
prompts is untrusted and passed as data blocks, with tools off unless the grant lists them;
outputs that trigger actions (cronly) must match a structured-output schema. Terms and Privacy
on all four sites name Anthropic as a processor for these features (L11).

## 12. Artifacts and documents (AN11)

### 12.1 Inside Claude: artifacts that use the sites

A claude.ai or Claude Code artifact cannot `fetch` our sites (its CSP allows only its own origin),
but it can call **connector tools**, with each viewer's own connection and approval. So the sites
become artifact back ends by being good connectors:

- Stable, flat tool names on the gateway and each site (Claude Code checks the names a page
  declares against the connector's tools and refuses a publish when none match).
- Small, paginated, JSON-shaped results; read tools that are cheap and cacheable; write tools that
  quote.
- Tools artifacts need that agents don't: `hashbin_get` (content by hash or alias),
  `cronly_recent_runs` for dashboards, `subetha_poll` for live boards, `dba_joined_balances`.
- A skill and tested sample prompts for "an artifact backed by my sites" (live status board,
  publish button, schedule editor), and docs on what a viewer without the connector sees.

### 12.2 Outside Claude: republish an enhanced version on hashbin

What claude.ai offers is a private-by-default page on Anthropic's origin with a strict CSP, no
back end, viewer-paid AI and claude.ai-hosted storage. Republishing on hashbin adds what that
cannot: a public or custom-domain URL, content addressing and signed provenance, server-side state,
schedules, push notifications, device-bound access and composite billing. The facilities:

1. **Import.** The source is always taken from the user's side, never fetched by our servers from
   claude.ai: Claude Code's Artifact read (saved source file), claude.ai Export (standalone HTML for
   designs, Markdown/Word/PDF for Claude Docs, PowerPoint/PDF for decks), files from the Files API
   (skills output), or the Compliance API for Enterprise admins. `hashbin publish --from-artifact
   <file>` and an MCP tool `hashbin_publish_artifact` (body or, with file transfers β, a file)
   accept them.
2. **Provenance.** The publish records source kind, source URL and version id when given, "made
   with Claude", the publishing DBA account, a content hash and a DBA-signed provenance statement
   (shared with B12 GH5), shown on the hashbin page. Publishing someone else's shared artifact
   needs their permission; the tool asks the user to confirm they own it or may republish it.
3. **Enhancement by porting, not emulation.** Claude's artifact runtime interface is not a
   documented public API, so hashbin does not try to impersonate it. Instead the *enhance* skill
   has Claude rewrite the page's runtime calls against our SDKs: storage → hashbin per-viewer or
   shared storage through the DBA frame (S16); connector calls → direct calls to the four sites
   with the frame's device credential; "ask Claude" → the broker (billed to the publisher's or the
   viewer's link/balance, chosen in the app manifest); downloads → ordinary links; plus new
   capabilities (cronly schedule, subetha notifications, custom domain). The result declares a J5
   app manifest so a viewer consents once. A checker (`hashbin enhance --check`) flags leftover
   references that only work on claude.ai. If Anthropic later documents the runtime, a thin
   compatibility shim can be added (§17).
4. **Living documents.** A Claude Doc exported to Markdown becomes a hashbin page that a cronly
   job regenerates on a schedule through the broker (data from the sites, prompt from the doc's
   front matter), publishing a new content-addressed version under the same alias and notifying
   subscribers through subetha.
5. **Back into Claude.** Claude Code can publish a hashbin page as an artifact (single file, CSP
   rules); the enhance skill has a reverse mode that swaps direct calls for connector tools.

### 12.3 Files Claude generates

Documents from pre-built skills (`.docx`, `.pptx`, `.xlsx`, `.pdf`) via the Files API publish to
hashbin with the same provenance, and cronly can do it on a schedule (an `ai` action using Claude
skills and code execution — operator-paid only, since code execution cannot be linked-billed).

## 13. Events to and from Claude (AN9)

### 13.1 Site events start agent sessions

A J7 site event routed through subetha can trigger cronly, whose `agent_session` action (§11.3)
starts a session of a named agent in the user's organization through the Anthropic link (§9),
passing the event as the first user message (as data) and, optionally, a define-outcome rubric.
Use cronly rather than a Managed Agents scheduled deployment when the trigger is a site event,
the run needs retries, joins or a µ$ budget, or the result must be published or notified; use a
deployment for plain fixed-schedule agents.

### 13.2 Anthropic notifications into the fabric

Managed Agents webhook endpoints are registered by hand in the user's Console, so subetha offers a
provider-neutral Standard Webhooks ingest URL per user (`/v1/ingest/<provider>/<id>`, here
`anthropic`; B14 adds `openai`) with the `whsec_` secret entered in subetha
(write-only, like push credentials). subetha verifies the `webhook-id`/`webhook-timestamp`/
`webhook-signature` headers (Standard Webhooks; rejects old timestamps and replays), and republishes
thin events as site events (`claude.session.idle`, `claude.session.terminated`, `claude.vault.*`)
on the user's topic. Consumers fetch details through the Anthropic link.

### 13.3 Spend in the joined view

The Sites page gains a "Claude" row: Linked billing status and this month's linked spend through
DBA's app (from the broker's own ledger), plus, with `claude:usage:read` on a link, the
organization's usage from the Usage and Cost Analytics API β. Low-spend-headroom alerts reuse J3's
alert path.

## 14. Testing and local development (AN12)

No test talks to Anthropic. `test-utils/` gains fakes for `auth.claude.com` (PAR, token, revoke,
Linked billing errors), `api.anthropic.com` (Messages with usage, `count_tokens`, `/v1/oauth/token`
WIF exchange, the 402/403 billing errors, webhooks signing) and a Claude identity issuer (ID-JAG
signing with ES256). Conformance vectors: connector tokens, workload JWTs, ID-JAG accept/reject
cases (the launch list from Anthropic's EMA guide), webhook signatures. The J9 four-site local
stack runs a fake Claude client that performs CIMD + PKCE against local DBA and calls each site's
MCP. Live checks (owner, D26): a real custom connector from a test Team organization, Claude
Code `claude mcp add`, a Managed Agents vault, a linked test customer, a WIF link.

## 15. Order of work and IDs

| ID | Phase | Repos | Depends on |
|----|-------|-------|------------|
| AN1 | Claude-ready authorization server: CIMD, callbacks, `offline_access`, multiple resources, connector records, spec + vectors (§5.1–5.2) | DBA | S12 |
| AN2 | Each site as a DBA-protected connector; tool annotations, lazy auth, gates on writes (§5.3–5.4) | all four | AN1, J8 |
| AN3 | Gateway connector (§6) | DBA | AN2 |
| AN4 | Plugin, skills (plugin + Skills API), MCPB extension, MCP Apps, guides, directory submissions (§7) | DBA, siblings | AN2; D26 for listings |
| AN5 | Agents: vault recipes and CLI, agent keys, MCP connector sample, headless/device paths (§8) | DBA, CLI | AN1 |
| AN6 | Workload issuer, Anthropic links in the user's organization (§9) | DBA | — |
| AN7 | DBA OAuth app, Linked billing, broker with µ$ fallback, `claude:*` grants (§11.1–11.2) | DBA | AN6; **D26** for Linked billing |
| AN8 | Site features on the broker (§11.3) | cronly, subetha, hashbin | AN7, J6 |
| AN9 | Events to and from Claude; Claude spend in the joined view (§13) | all four | AN6, J7 |
| AN10 | Anthropic identity: EMA, links, `require.claude_org` (§10) | DBA | AN1 |
| AN11 | Artifacts and documents: connector tools for artifacts, import/provenance/enhance, living documents (§12) | hashbin, DBA | AN2; AN7 for broker-backed features |
| AN12 | Fakes, vectors, local stack and live checks (§14) | DBA | alongside each phase |

Progress is recorded in task B13 (and B17 for the shared pieces) and in each sibling's own STATUS
or PLAN.md.

## 16. Cost and pricing (D37)

The operations are members of the D37 families ([vendor_integrations.md](vendor_integrations.md)
§6): `connector_token`, `gateway_call`, `link_token`, `broker_fee` (charged in µ$ on every payer),
operator-paid tokens at `ceil(1.64 × list cost) + fixed`, `identity_exchange` (EMA), subetha
`ingest_delivery` and hashbin `import`, with counts in `OPERATIONS` and `src/cost-counts.test.js`.
Linked billing will cost the operator nothing per request beyond its own Anthropic rate limits and
usage tier; the operator's tier spend cap stops linked requests too, so the cost monitor (L10)
watches it.

## 17. Open decisions and later ideas

- **D26 — Anthropic registrations and terms** (ops/legal): the operator's Claude organization on
  direct billing; the OAuth app (name, logo, redirects, default workspace, service account, WIF
  subject pattern) and the Linked Billing Beta Terms; Connectors Directory and plugin directory
  submissions (review criteria, test account), Enterprise Managed Auth marking; Terms/Privacy on
  all four sites for Anthropic as processor, Claude org links, emails matched for EMA, encrypted
  connection refresh tokens, artifact provenance (L11); and whether the operator-paid broker is
  allowed reselling under Anthropic's commercial terms (B14 D29 asks the same of OpenAI).
- **Beta exposure.** Claude Platform OAuth, Linked billing, Claude-issued assertions, the MCP
  connector, Managed Agents and file transfers are beta. Each sits behind a feature flag and a
  fallback (µ$ payment, OAuth consent, API agents) so a change on Anthropic's side degrades rather
  than breaks a solution.
- Later: Bedrock/Claude Platform on AWS behind the broker (Foundry is B15, Vertex B16); per-customer Linked
  billing tokens instead of the operator service account; an artifact runtime shim if Anthropic
  documents the interface; OpenTelemetry trace context passed from the broker to the sites;
  answering DBA gates from Claude Tag; a combined Claude activity panel; the
  MCP Events adapter (B14 OA4) for Claude once it subscribes to server events; mTLS-bound
  connector tokens (B14 §6.3) if Anthropic presents a client certificate.
