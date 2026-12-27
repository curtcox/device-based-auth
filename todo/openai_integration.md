# OpenAI, ChatGPT and Codex in composite solutions — plan

task B14; decisions D27 and D29 (prices: D37). It spans DBA, `hashbin.org`, `cronly` and
`subetha`, checked out side by side; each sibling records its part in its own TASKS.md. It
builds on B11 ([joined_accounts.md](joined_accounts.md): J2, J5, J6, J7, J8) and **reuses most of
[anthropic_integration.md](anthropic_integration.md)'s machinery** (B13, §5 here).

**Shared pieces** are designed in [vendor_integrations.md](vendor_integrations.md) (B17, D36),
which wins where the two differ; the §5 table names the combined ID for each shared row. Almost
all of this plan was built as those shared pieces, so [vendor_integrations.md](vendor_integrations.md) §9 holds the detail.
The owner's live checks are in [docs/ops/live-checks.md](../docs/ops/live-checks.md).

OpenAI product facts were last checked on 2026-11-29 (developers.openai.com, learn.chatgpt.com,
help.openai.com); several are **beta** (β) or **unverified** (marked). Re-check one before relying
on it.

## 1. Goal

Someone with an OpenAI account (a ChatGPT plan, an OpenAI API organization, or both) should be able
to build one solution out of OpenAI's products and the four sites without pasting long-lived
secrets anywhere, with one consent per solution, one place to see and revoke everything, and spend
bounded by DBA grants on our side and by OpenAI's project spend limits on theirs. The same five
scenarios as B13, in OpenAI's terms:

1. **ChatGPT and Codex use the sites.** In ChatGPT (chat, Work, dots) and Codex (app, CLI, IDE,
   cloud), a person installs one plugin or adds the sites as custom MCP servers and asks for
   publishing on hashbin, schedules on cronly, notifications through subetha and DBA credential
   management.
2. **Agents use the sites.** Responses API agents (remote MCP tool), the Agents SDK, the Agents API
   β and Codex cloud tasks reach the sites with narrow, revocable DBA credentials.
3. **Sites call OpenAI.** A cronly job, a subetha transform or a hashbin publish step runs an
   OpenAI model (text, images, transcription, moderation), billed to the user's own OpenAI
   organization through a WIF link where they set one up, and to their prepaid µ$ balance
   otherwise.
4. **Events flow both ways.** Site events reach ChatGPT as MCP Events that start event-triggered
   tasks; OpenAI webhooks (background responses, batches, agent sessions) become site events that
   subetha delivers and cronly reacts to.
5. **Documents and pages get more capabilities.** Files that ChatGPT Work produces and pages from
   ChatGPT Sites can be republished on hashbin with provenance and the sites' capabilities;
   hashbin apps gain OpenAI features (voice, images) without holding an OpenAI key.

## 2. Owner decisions (D27)

| Question | Choice |
|----------|--------|
| Who pays for OpenAI usage when a site runs it | **WIF link first, µ$ fallback.** OpenAI has no third-party billing like Anthropic's Linked billing. A user's OpenAI organization trusts DBA's workload issuer through workload identity federation (an "OpenAI link"), so usage bills that organization at its own rates, under its project spend limits, with no stored key. Users without a link are served on the operator's OpenAI organization and charged in µ$, only when their grant allows it. **No OpenAI API key, user's or operator's, is stored anywhere.** |
| How the sites appear in ChatGPT and Codex | **One gateway plugin plus site servers.** ChatGPT and Codex share one Plugin Directory, and a plugin holds at most one remote MCP server, so the listed plugin is backed by DBA's gateway connector (B13 AN3), built from the same source as the Claude plugin. Each site's own MCP server stays addable as a custom server. Top-ups stay on the sites through Stripe (OpenAI forbids selling credits in ChatGPT). |
| OpenAI identity | **A linked identity on the DBA hub**, as GitHub (D21) and Claude (D24) are. Apply for the Sign in with ChatGPT trial and link ChatGPT users by `sub` and verified email; grants may require a linked OpenAI organization (proved by the WIF link) or a call from a given ChatGPT workspace (proved by OpenAI's mTLS client certificate). Sign-in to DBA itself stays Clerk/DBA. |
| ChatGPT plan usage (Sign in with ChatGPT tokens that spend a user's plan allowance) | **Local tools only.** Only code running on the user's own machine and under their control may use it, as OpenAI's terms require: the `dba` CLI, and hashbin's browser-side AI host if OpenAI admits it to the trial. Our servers never receive, store or proxy ChatGPT plan tokens. |
| First phases | All five scenarios, in the order of §16. |

## 3. Where it stands

Built in DBA and the siblings, proved against fakes and on the joined local stack (including
ChatGPT's signed client assertions), but **not yet used with a real ChatGPT or Codex client or
OpenAI organization**. Flags: `openai_wif` (OA6 links; custom issuers are self-serve since 2026),
`chatgpt_mtls` with `CHATGPT_MTLS_CA` (OA1), `operator_payers` (operator-paid OpenAI, OA7).

| ID | State | Left |
|----|-------|------|
| OA1 | Built: ChatGPT and Codex known clients (CIMD, `private_key_jwt` binding stable refresh tokens), `offline_access`, `cnf.ca` mTLS binding behind `chatgpt_mtls` | Live check; whether Workers see ChatGPT's client certificate (§6.3) |
| OA2 | Built: connector tokens on every site's `/mcp`, explicit hints, `securitySchemes`, `openai/toolInvocation/invoking\|invoked`, `_meta["mcp/www_authenticate"]` on step-up and site 403 tool errors | Live check |
| OA3 | Built: ChatGPT/Codex plugin build (validated offline), skills uploadable with `scripts/publish-skills.mjs --provider openai`, Codex CLI and `AGENTS.md` recipes, workspace admin guide | Directory submission (D29) |
| OA4 | Partly: subetha's MCP server advertises events and takes `events/subscribe` (subetha 23a54cf, 2026-12-14). Not on the gateway: its subscriptions were charged for but nothing delivered to them, so they were withdrawn on 2026-12-25 (`^mcp-events-withdraw`) | Live check from ChatGPT; a gateway adapter only with delivery built (§8) |
| OA5 | Partly: Responses API, Codex cloud and Codex CLI recipes, agent keys | Live runs: an Agents API session through a vault (`dba openai vault add`, `host=agents-api` policy, built 2026-12-14) and Codex cloud |
| OA6 | Built: OpenAI links with probes (behind `openai_wif`) | Issuer enablement by OpenAI (D29); live check (live-checks §2.3) |
| OA7 | Built: `POST /api/v1/openai/responses` (incl. background), Realtime client secrets, operator payer with moderation first | Live checks |
| OA8 | Built: `POST /api/v1/openai/moderations`, OpenAI Batch API (`GET\|POST /api/v1/openai/batches*`), Audio Transcriptions (`POST /api/v1/openai/audio/transcriptions`), and Vector Stores (`GET\|POST\|DELETE /api/v1/openai/vector_stores*` with required non-ZDR acknowledgement + inline page sync, §11.4) on the broker; cronly `ai` action, subetha transforms and topic moderation, hashbin publish steps and dispute triage | Live runs |
| OA9 | Built: subetha `/v1/ingest/openai/<id>` (pasted secret), DBA webhook endpoint registration by API (`GET|POST /api/v1/openai/webhooks`, `DELETE /api/v1/openai/webhooks/:id` through an OpenAI link with write-only SubEtha secret handoff, §12.1), link spend rows, local `dba openai usage` | Live check (whether a link's service account may create webhook endpoints is unverified) |
| OA10 | Built behind flags: `require.openai_org`, `require.chatgpt_workspace`, Sign in with ChatGPT identity link (`openai_signin`), Web Bot Auth, agent-browser refusals and the $50/day agent deposit cap on all four sites | D29 Sign in with ChatGPT trial admission; live checks |
| OA11 | Built: `chatgpt.*`/`codex` provenance sources, ChatGPT/MCP Apps in `dba enhance-check`, reverse-mode HashBin MCP App preview (`ui://devicebasedauth.org/hashbin-preview` on `/mcp/all`, §14.2), Realtime secrets for the frame, local `dba openai login\|status\|logout\|draft` storing ChatGPT plan tokens in the OS keychain (`store: false`, `stream: true`, never sent to DBA, §14.4) | hashbin's AI host must drop GPT-4.1/GPT-4o before **2027-01-14** (hashbin's own STATUS); live checks |
| OA12 | Built: fakes, vectors and joined-stack proofs alongside each phase | The live checks above |

## 4. OpenAI capabilities considered

"Phase" points at §16. β = beta or preview. "AN" = shared with the Anthropic plan.

### 4.1 ChatGPT and Codex as clients

| Capability | Use in composite solutions | Phase |
|------------|---------------------------|-------|
| **Plugins** (replaced the App Directory on 2026-07-09; one directory for ChatGPT and Codex; skills + at most one remote MCP server + optional UI + hooks; `plugin.json` per the agent-plugins.org schema, Claude-compatible manifests accepted) | One plugin, same source as the Claude plugin (§7.2) | OA3 |
| Custom MCP servers (chatgpt.com/plugins → Add custom MCP server; streamable HTTP or Secure MCP Tunnel; Pro read/fetch only, Business/Enterprise/Edu read and write on web) | Each site added directly (§7.1) | OA2 |
| ChatGPT's OAuth client: CIMD preferred (`https://chatgpt.com/oauth/client.json` when RFC 9207 is met), DCR, static credentials; PKCE S256 required; redirect `https://chatgpt.com/connector_platform_oauth_redirect`; `resource` on authorize and token requests; `offline_access` for refresh tokens (help article, not the developer page) | DBA's authorization server meets each (§6) | OA1 |
| OpenAI's **mTLS client certificate** on connector calls (chain to the "OpenAI Connectors mTLS intermediate CA", SAN `mtls.prod.connectors.openai.com`); published egress IPs | Sender-constrains ChatGPT connector tokens and authenticates the `openai/*` request metadata (§6.3) | OA1 |
| `securitySchemes` (`noauth`, `oauth2`, both = optional auth); `_meta["mcp/www_authenticate"]` to start linking | Lazy auth for free tools; step-up for writes (§7.1) | OA2 |
| Write confirmation by default for any tool without `readOnlyHint`; listing requires all three hints set explicitly | Annotate every tool on every site (§7.1) | OA2 |
| Workspace admin controls: RBAC for plugins, per-tool read/write toggles, "frozen" tool snapshots republished by an admin, verified-domain restriction, import of plugins from GitHub | Stable tool names; an admin guide (§7.3) | OA2, OA3 |
| **MCP Apps** (`_meta.ui.resourceUri`, `ui/*` bridge, `_meta.ui.csp`, required unique `_meta.ui.domain`); `window.openai` legacy extras (`uploadFile`, `requestModal`, `requestCheckout`) | The same UI resources as B13 §7.3 | OA3 |
| **MCP Events** β (draft spec; servers advertise `events`; `events/subscribe` with a `whsec_` secret; Standard Webhooks–signed POSTs, one event each, ≤ 256 KiB, challenge/echo, `refreshBefore`, cursor replay); used by ChatGPT Work and dots, and by event-triggered scheduled tasks | The J7 fabric reaches ChatGPT (§8) | OA4 |
| **ChatGPT Work** and **dots** (agents built on Codex, with plugins, scheduled tasks and a cloud browser) | Clients of the plugin; their browser is "agent traffic" (§13.3) | OA3, OA10 |
| **Scheduled tasks** (RRULE; event triggers for Gmail, Slack, GitHub PRs and plugin MCP Events; Team Tasks in the cloud) | Overlap with cronly; when to use which (§12.3) | OA4 |
| **ChatGPT Sites** β (pages and light apps from Work; versions, custom domains, visitor sign-in; **no documented export or API**) and Work outputs (documents, spreadsheets, presentations) | Republish on hashbin (§14) | OA11 |
| **Codex**: CLI/IDE/app MCP client (`[mcp_servers]` in `config.toml`, `codex mcp add --url`, `codex mcp login` with CIMD or DCR, `bearer_token_env_var`, `enabled_tools`, 60 s default tool timeout), `codex exec --json --output-schema`, Codex cloud environments (environment variables, **network secrets** substituted by a proxy for allowed hosts, personal vaults, OIDC to clouds), Codex SDK, `@codex review` on GitHub, AGENTS.md, skills (`$name`) | Docs, the plugin, agent keys in network secrets (§9.4) | OA3, OA5 |

### 4.2 OpenAI API platform

| Capability | Use | Phase |
|------------|-----|-------|
| **Responses API** (`store` defaults to true; structured outputs; prompt caching with `prompt_cache_key`; background mode with `2h`/`8h` discounted windows) | The broker (§11) | OA7 |
| **Remote MCP tool** (`server_url`, `authorization` token resent on every request and never stored by OpenAI, `require_approval` default `always`, `allowed_tools`, `defer_loading`); Secure MCP Tunnel | API agents use the gateway with a connector token (§9.1) | OA5 |
| Built-in tools: web search, file search, shell and hosted **Skills**, computer use, image generation, tool search, Programmatic Tool Calling | Broker callers may list them; skills uploaded from the shared source (§7.2) | OA7, OA3 |
| **Agents SDK** (with Sandbox Agents) | Runs on user machines: device credentials (§9.3) | OA5 |
| **Agents API** β (hosted Codex harness: agents, environments incl. self-hosted, durable sessions, MCP servers; `agent.*` webhooks; US only, not ZDR; **no scheduling**) | cronly starts sessions (§11.4); sessions reach the sites (§9.2) | OA5, OA8 |
| **Webhooks** (Standard Webhooks; 27 event types incl. `response.*`, `batch.*`, `agent.session.*`, `safety.alert.created`; registered in the dashboard **or by API** `POST /webhook_endpoints` per project; 72 h retries) | subetha ingest, shared with B13 (§12.1) | OA9 |
| Batch API (50 % off, 24 h, Responses/embeddings/moderation/images) | cronly bulk work on a link or µ$ | OA8 |
| Conversations, Files, vector stores (kept until deleted, **not ZDR-eligible**) | Optional: hashbin pages synced into a user's vector store through their link (§11.4) | OA8 |
| Images (gpt-image models), transcription (`gpt-transcribe`), realtime voice | Publish-time steps on hashbin; subetha transcripts; voice in hashbin apps (§14.3) | OA8, OA11 |
| **Realtime API** with ephemeral client secrets (`ek_…`, 10 s–7,200 s, `OpenAI-Safety-Identifier` header) | The broker mints secrets for browser apps (§14.3) | OA11 |
| **Moderation** (`omni-moderation-latest`, free) | Operator-paid screening before operator-paid calls and in hashbin dispute triage (§11.3) | OA7, OA8 |
| Embeddings | Not planned (hashbin search later) | later |
| Usage and Costs APIs (admin key only) | Not reachable through a link (WIF mappings cannot carry Admin API scopes); a local CLI command with the user's own admin key (§12.2) | OA9 |
| `safety_identifier` (stable hashed per-user id; a high-confidence violation blocks that id permanently, repeated ones can cost the organization access) | The broker sends one per DBA account (§11.3) | OA7 |
| Data controls: ZDR by approval (forces `store:false`; not for Conversations, Files, vector stores, Batch, Agents API, ChatKit), regional hosts (`eu.api.openai.com`, …) set per project | A link runs in the user's own project, so *their* ZDR and residency apply (§10.4) | OA6 |

### 4.3 Identity, billing and administration

| Capability | Use | Phase |
|------------|-----|-------|
| **Workload identity federation** (exchange at `https://auth.openai.com/oauth/token` with token exchange, `identity_provider_id` and `service_account_id`; ≤ 1 h tokens, no refresh; OIDC discovery + JWKS with unique `kid`; mappings by exact claims or CEL, one trailing wildcard, exactly one must match, no Admin API scopes; dashboard setup only; **custom issuers need OpenAI support**; accepted algorithms unverified) | OpenAI links (§10) and the operator's own keyless access (§11.2) | OA6 |
| Projects, service accounts, custom roles, restricted keys, project spend limits (hard limit → `429`), key-lifetime policy | Documented least-privilege setup for a link (§10.2) | OA6 |
| **Sign in with ChatGPT** β (OIDC, issuer `https://auth.openai.com`, PKCE, `oaiapp_` client ids, `openid profile email`; limited trial for commercial partners; "Continue with ChatGPT" nests inside a plugin's own OAuth) | Linking a ChatGPT identity (§13.1) | OA10 |
| Sign in with ChatGPT **plan usage** β (`offline_access resource.invoke chatgpt.tokens.use.direct`; Responses API against the user's plan; `store:false` and streaming required; terms: local, user-controlled token storage, no pooling) | Local tools only (D27, §14.4) | OA11 |
| Azure OpenAI / Microsoft Foundry (Entra ID workload identity) | An Azure link as a payer for `openai:*` (B15 §16) | B15 MS11 |

### 4.4 Commerce and agent traffic

| Capability | Use | Phase |
|------------|-----|-------|
| Plugin listing rules: no selling of digital goods, subscriptions, tokens or credits; no upsells or ChatGPT-specific surcharges; no collecting API keys, passwords or OTPs | Tools quote and spend existing balances; top-ups link out to the site (§7.3) | OA3 |
| Agentic Commerce Protocol (product feeds, physical goods); standalone Instant Checkout wound down; payment sheet private beta | Not used | — |
| **ChatGPT Wallet** (Pro, US, from 2026-11-13: a dot pays on the merchant's existing checkout page with a network token) | A dot may top up the user's own balance on our Stripe Checkout; recognised and bounded (§13.3) | OA10 |
| **Web Bot Auth** on cloud-browser requests (RFC 9421 `Signature`, `Signature-Input`, `Signature-Agent: "https://chatgpt.com"`; keys at `https://chatgpt.com/.well-known/http-message-signatures-directory`; Cloudflare bot tag `chatgpt-agent`) | The sites recognise agent traffic and keep sensitive actions human-only (§13.3) | OA10 |

### 4.5 Not used, retired or ending

- **ChatGPT plan tokens on our servers** (D27). Our servers never receive them.
- **Custom GPTs and GPT Actions**: GPTs retire 2026-12-11 and actions do not migrate; plugins
  (MCP) replace both.
- **Retired or ending**: ChatGPT agent mode and the Atlas browser (stopped 2026-08-09), Pulse,
  standalone Instant Checkout, the Assistants API (shut down 2026-08-26), the Sora/Videos API
  (2026-09-24), Agent Builder and Evals (2026-11-30), self-serve fine-tuning job creation
  (2026-12-15), `codex mcp-server` (replaced by the experimental app-server), and the legacy API
  connectors (`connector_id`). ChatKit's recommended path needs a Python server per app; hashbin
  apps use the broker through the frame instead (later idea, §18).
- **Storing API keys**: OpenAI's Services Agreement forbids transferring API keys to third parties
  and reselling access; we never ask for or keep one (D27).

## 5. Shared with the Anthropic plan (B13)

The two plans describe one design with two providers. Build each shared piece once, provider-
neutral, in the earlier of the two phases that needs it:

| Piece | Built in → combined ID | OpenAI adds |
|-------|----------|-------------|
| Authorization server for AI clients: CIMD, client callbacks, `offline_access`, multiple resources, RFC 9207 | AN1 → VX6 | ChatGPT and Codex clients, mTLS-bound tokens (§6) |
| Connector records (one consent, many audiences, one Revoke) | AN1 → VX6 | Client display names "ChatGPT", "Codex"; workspace id (§6.2) |
| Site MCP servers protected by DBA; annotations; gates on writes | AN2 → VX8 | Explicit three hints, `securitySchemes`, `_meta["mcp/www_authenticate"]` (§7.1) |
| Gateway connector `/mcp/all` | AN3 → VX8 | Nothing new; it is the ChatGPT plugin's one server |
| Plugin, skills, MCP Apps | AN4 → VX8 | A ChatGPT/Codex build of the same source (§7.2) |
| Agent keys `dbag_` | AN5 → VX9 | Codex cloud network secrets (§9.4) |
| Workload issuer and provider links | AN6 → VX2 | `provider: "openai"`, per-provider `aud`, a negative probe (§10) |
| Broker core: payer choice, reservation, ledger, refusal codes, no logging | AN7 → VX10 | An OpenAI adapter and `openai:*` grants (§11) |
| Standard Webhooks ingest in subetha | AN9 → VX4 | `/v1/ingest/openai/<id>`, registration by API (§12.1) |
| Provenance statements on hashbin | AN11 (and GH5) → VX12 | "made with ChatGPT" source kinds (§14) |
| Fakes and vectors | AN12 → VX14 | OpenAI fakes (§15) |

## 6. ChatGPT and Codex as OAuth clients (OA1)

### 6.1 Authorization server additions (on top of AN1)

- **ChatGPT client.** Accept the CIMD client `https://chatgpt.com/oauth/client.json` and its
  redirect `https://chatgpt.com/connector_platform_oauth_redirect`. DBA already sends `iss` on
  every redirect including errors, so ChatGPT uses the stable client and redirect; a test keeps it
  that way (a regression would move ChatGPT to per-connection `{callback_id}` URLs). DCR stays for
  older connections. `private_key_jwt` with ChatGPT's JWKS (`/oauth/jwks.json` on the metadata
  origin) is optional; advertise it only when implemented (AN1 rule).
- **Codex client.** `codex mcp login` uses CIMD or DCR (`--oauth-client-registration`) with a
  loopback callback whose port and URL are configurable; AN1's loopback rule covers it. Record the
  CIMD document URL Codex presents when first seen (unverified today).
- **Scopes.** Add `offline_access`. Do **not** add `email` to `scopes_supported` for the MCP
  resource until userinfo returns `email_verified: true` for the account's verified email: if
  `openid email profile` are all advertised ChatGPT asks for them, and Enterprise domain checks
  read them. When added, `email` returns only the Clerk-verified address.
- **Deadlines.** ChatGPT publishes no timeouts; AN1's no-subrequest hot path applies.

### 6.2 Connector records for ChatGPT

The record (AN1) gains `client: "chatgpt" | "codex"`, the ChatGPT workspace id seen at consent
(from mTLS-verified metadata, §6.3) and the plan type when ChatGPT reports it. The dashboard shows
"ChatGPT (workspace X) — 4 sites" with one Revoke. Tokens carry `svc: "connector"`; each site
verifies offline as in AN1.

### 6.3 mTLS: sender-constrained ChatGPT tokens

ChatGPT presents OpenAI's mTLS client certificate on connector calls. Cloudflare can request and
validate client certificates and exposes the result to the Worker (`request.cf.tlsClientAuth`;
confirm the zone setting and that it works with a non-Cloudflare CA before building). Then:

- Tokens issued to the ChatGPT client carry a `cnf` claim naming **OpenAI's intermediate CA**
  (a variant of RFC 8705, which binds the leaf; the leaf rotates, so we bind the issuer): a site
  accepts them only on requests whose validated chain ends at that CA. A stolen ChatGPT connector token is useless outside OpenAI's
  egress — a partial answer to bearer tokens that B13 §5.2 lacks for Claude.
- Request metadata `openai/subject`, `openai/organization` and `openai/session` is trusted **only**
  on such requests; otherwise it is ignored. `openai/organization` is what
  `require.chatgpt_workspace` checks (§13.2).
- If client-certificate validation turns out impossible on Workers, fall back to OpenAI's
  published egress IP ranges as a weaker signal (logged, not enforced) and keep tokens unbound.

## 7. The sites in ChatGPT and Codex (OA2, OA3)

### 7.1 Each site as a ChatGPT-ready MCP server (OA2, extends AN2)

- Every tool sets `readOnlyHint`, `destructiveHint` and `openWorldHint` explicitly (listing
  requirement; ChatGPT treats any tool without `readOnlyHint` as a write needing confirmation).
- `securitySchemes`: free reads (`quote`, `inspect_credential`, public hashbin reads, cron
  explanation) declare both `noauth` and `oauth2`; the rest `oauth2` with their scopes. A tool
  needing more scope returns `_meta["mcp/www_authenticate"]` with `error: "insufficient_scope"`.
- **Stable tools.** Workspaces freeze a server's tool list until an admin republishes, so a tool's
  name and input schema never change meaning: new behaviour gets a new tool or an optional field,
  and removed tools keep answering with a clear error for a deprecation window.
- `openai/toolInvocation/invoking|invoked` status strings (≤ 64 characters) on long tools.
- Untrusted content stays in labelled fields (AN2 §5.4); ChatGPT's Pro plan is read/fetch only, so
  write tools say so in their description rather than failing obscurely.

### 7.2 One plugin source for Claude, ChatGPT and Codex (OA3, extends AN4)

The `devicebasedauth` plugin repository builds two outputs from one source:

- **Claude build** (AN4): connectors for the gateway and the four sites, skills, no hooks.
- **ChatGPT/Codex build**: `plugin.json` per `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`
  with OpenAI settings under `extensions.com.openai`, `mcp.json` with **only the gateway**
  (`type: "streamable-http"`), the same `skills/<name>/SKILL.md`, no hooks (a plugin with hooks
  cannot be listed). A test fails when either build drifts from the source.
- Skills are written for both hosts (no Claude- or ChatGPT-only tool names in prose; host notes in
  a short section). The same `SKILL.md` files can be uploaded as OpenAI hosted-shell Skills and
  Anthropic Agent Skills by the user's own script (AN4 `scripts/publish-skills.mjs` gains
  `--provider openai`).
- MCP Apps UI resources (AN4 §7.3) are shared; each declares `_meta.ui.domain` (a dedicated
  sandbox subdomain per server, e.g. `ui.devicebasedauth.org`) and a `_meta.ui.csp` limited to the
  site's own origins. Approvals stay on devicebasedauth.org, never in the widget.

### 7.3 Listing, docs and admin guide (OA3)

- Plugin Directory submission (D29): verified organization, domain proof at
  `/.well-known/openai-apps-challenge` on devicebasedauth.org, privacy/terms/support URLs, a test
  account that works without MFA or magic links (a dedicated reviewer account with a funded
  balance and **no gates**, revocable after review), 5 positive and 3 negative test cases, a video.
- Tools never sell credits: a spending tool that hits `402` returns the balance and a link to the
  site's top-up page, with no price uplift for ChatGPT (listing rules).
- Guides: adding the plugin in ChatGPT and Codex; adding a single site as a custom MCP server;
  Codex `config.toml` snippets (`codex mcp add <name> --url …`, `codex mcp login`,
  `enabled_tools`); an AGENTS.md snippet for repositories that use the sites; and a workspace
  admin guide (RBAC, per-tool toggles, republishing after tool changes, verified-domain
  restriction, importing the plugin from GitHub).

## 8. MCP Events: site events into ChatGPT (OA4)

This is the design; the gateway's half is not built (§3). Run and content events go from the sites
straight to subetha, so DBA cannot deliver them itself: subscriptions need subetha's delivery path.
The withdrawn code (validation, challenge, storage) is in git before 2026-12-25.

The J7 event fabric gets an MCP adapter so ChatGPT Work, dots and event-triggered scheduled tasks
can react to site events (a cronly run failed, a hashbin page changed, a subetha topic received a
message, a DBA credential was revoked):

- The gateway and subetha's MCP server advertise `events` (in `initialize` and `server/discover`)
  with one event type per J7 event kind the connector's grants may read.
- `events/subscribe` from an authenticated connector token creates a **subetha subscription**
  owned by the user's account: delivery URL, `whsec_` secret (stored encrypted, write-only),
  filter, expiry. The URL must be `https`, public (cronly's destination blocklist) and, for the
  ChatGPT client, on an OpenAI-owned host; the first delivery is the challenge/echo exchange.
- Delivery is subetha's existing outbound path signed per Standard Webhooks (`webhook-id`,
  `webhook-timestamp`, `webhook-signature`, `X-MCP-Subscription-Id`), one event per request,
  ≤ 256 KiB (larger events carry a reference the client fetches with a tool), retried with
  backoff, replayable from a cursor, refreshed before `refreshBefore` or expired.
- Each delivery is a priced subetha operation charged to the subscriber's balance (D37) under the
  connector record's spend cap; revoking the connector cancels its subscriptions.
- Event payloads are untrusted data for the model; they carry ids and summaries, not page bodies.

**When to use which scheduler.** A ChatGPT scheduled task (RRULE or event-triggered) suits "have
ChatGPT do something"; cronly suits runs that need site triggers beyond MCP Events, retries,
joins, µ$ budgets, or results published to hashbin and sent through subetha. A cronly job can
also start a ChatGPT-side run only indirectly (by emitting an event a task subscribes to).

## 9. Agents use the sites (OA5)

### 9.1 Responses API agents

The remote MCP tool takes `authorization` per server and per request. The agent's backend obtains
a connector token for the gateway through DBA's OAuth (as any OAuth client, AN1) and refreshes it;
`allowed_tools` and `require_approval` are generated from the annotations (reads `never`, writes
and destructive tools `always`). A CI-executed sample shows the loop with the gateway.

### 9.2 Agents API β

Sessions list the gateway as an MCP tool (`agent.tools[]`, `type: "mcp"`, HTTP transport,
`connection_origin: "service"`). Re-checked 2026-12-14: vaults hold `mcp_oauth` credentials with
refresh settings (`POST /v1/vaults/{vault_id}/credentials`), attached to sessions with `vault_ids`;
OpenAI refreshes them. Built: `dba openai vault add` (DBA's OAuth on the owner's machine, then the
credential stored with the owner's OPENAI_API_KEY) and the gateway policy `host=agents-api`
(`allowed_tools`, destructive tools left out, since the MCP tool has no approval setting).
Environment-origin HTTP cannot use vaults: an agent key in `transport.authorization`. Self-hosted
environments hold a real device key (§9.3).

### 9.3 Agents SDK, Sandbox Agents, `codex exec`, Codex CLI

On the user's machines these use real device credentials: `dba enroll` once, then `dba mcp`
(stdio, DPoP) or `dba headers`. In CI, B12 GH3 gives DBA access from GitHub OIDC and OpenAI's own
WIF GitHub provider gives OpenAI access, so a workflow running `codex exec` needs no stored
secret for either; a sample workflow shows both.

### 9.4 Codex cloud

Codex cloud **network secrets** are substituted by a proxy for allowed HTTPS hosts, so a sandboxed
program sees only a placeholder — the same shape as Managed Agents vault variables. Store an
**agent key** (`dbag_…`, AN5) as a network secret allowed only for the four sites' hosts; never as
a plain environment variable. A guide shows the setup with a 30-day key and a spend cap.

## 10. OpenAI links by workload identity federation (OA6)

### 10.1 One workload issuer, provider-keyed links

The workload issuer is AN6's `https://devicebasedauth.org/workload` (separate keys, DBA-generated
`sub`, ≤ 5-minute tokens, unique `jti`). Links become provider-keyed records:
`{ provider: "openai", org, project, identity_provider_id, service_account_id, allowed operations,
monthly cap }`. The workload JWT has `sub` = `dba:acct:<account>:link:<link id>`, `aud` =
`https://devicebasedauth.org/workload/openai` (never shared with another provider), and no
user-supplied value in any claim. If OpenAI does not accept ES256, the issuer publishes an RS256
key for this audience only (each with its own `kid`), as it must for Entra (B15 §7.1).

### 10.2 Setting up a link

1. On DBA the user creates an OpenAI link: organization, project (recommend a **dedicated project**
   with a monthly hard spend limit and the data-residency region they need), what DBA may do
   (Responses with an allowed model list, Realtime secrets, Batch, Agents API sessions, webhook
   registration, vector stores), a monthly DBA-side cap. DBA shows the issuer, audience and exact
   subject to configure.
2. In the OpenAI dashboard (setup is dashboard-only) they add the identity provider, a service
   account with a custom role holding only those permissions, and a mapping that matches the
   exact `sub` (no wildcard) and `aud`. The dashboard now takes any OIDC issuer (read
   2026-12-27; not yet tried, docs/ops/live-checks.md §2.3), so no support request is needed.
3. **Verification, including a negative probe.** DBA exchanges a token and calls a harmless
   endpoint (Models API). It then mints a token with a fresh random subject
   (`dba:probe:<random>`) for the same identity provider and service account; if *that* exchange
   succeeds, the mapping is too broad (a wildcard would let any DBA account that learns these ids
   bill this organization), so the link is refused with instructions. The probe repeats weekly.
4. Sites ask DBA (J2 service token) for an OpenAI access token for a link; DBA mints, exchanges,
   caches for the token's lifetime (≤ 1 h, no refresh) and returns it only for operations the
   link allows. Siblings never see the workload JWT.

Revocation: deleting the link stops minting at once; disabling the mapping in OpenAI stops it on
their side. A `429` from the project's hard limit marks the link "at limit" and raises
`openai.link_limited` (J7).

### 10.3 What DBA never does

Store an OpenAI API key or admin key; ask for Admin API scopes (WIF cannot carry them anyway);
mint for a link the account does not own; let siblings see workload JWTs.

### 10.4 Why links matter for data

A request on a link runs in the **user's** project, so their ZDR approval, residency region and
retention apply, and their spend limit is the hard stop. Operator-paid requests run in the
operator's organization under its settings, which the consent page states.

## 11. Sites call OpenAI: the broker (OA7, OA8)

### 11.1 Grants

New audience `openai` with actions:

| Action | Grant fields |
|--------|--------------|
| `openai:responses` | `models` allow-list, `max_output_tokens`, `tools` allow-list (built-in tools and remote MCP off by default), `billing: ["link", "balance"]` in preference order, `link`, `limits.spend_usd_per_month` |
| `openai:realtime` | `link` or `balance`, `models`, `max_session_seconds`, `limits` |
| `openai:batches` | `link` or `balance`, `models`, `limits` |
| `openai:agents` | `link` (required), allowed agent ids, per-session budget |
| `openai:files` | `link` (required), vector store ids, size cap |

### 11.2 Route and payer

`POST /api/v1/openai/responses` (and `/realtime/client_secrets`, `/batches`, `/agents/sessions`),
callable by siblings with a J2 service token or by a device/job credential (J6). The shared
broker core (AN7) checks the grant, computes the maximum cost (input bound from OpenAI's input
token count endpoint where available, else a conservative bound from byte length, plus
`max_output_tokens`), and picks the first allowed payer usable now:

- **link** — an access token from §10, billed to the user's project;
- **balance** — reserve the maximum in µ$ and call as the operator. The operator itself is keyless:
  DBA's workload issuer is federated into the operator's OpenAI organization
  (`sub` = `dba:operator:openai`), so no `OPENAI_API_KEY` secret exists.

It never moves a refused link request to µ$ unless `balance` is in the grant; it records tokens,
payer and price on the ledger row; the site's own µ$ fee is charged either way (§17).

### 11.3 Request hygiene

Forced `store: false` (and no `conversation`, `previous_response_id` or `background` on operator-
paid calls; background is allowed on links, §11.4); `safety_identifier` = an HMAC of the DBA
account id under a per-provider key, so a block hits one account, not the operator; operator-paid
calls are screened with free `omni-moderation-latest` first and refused on high-confidence
flags; `prompt_cache_key` per account; site content passed as data with tools off unless granted;
outputs that drive actions must match a structured-output schema; no prompt or output is logged.

### 11.4 Site features (OA8)

- **cronly**: the provider-neutral `ai` action (B13's `claude` action generalised: provider,
  model, prompt template, input, output schema, max tokens); long runs use background mode on a
  link and finish on the `response.completed` webhook (§12.1) instead of holding a Worker; an
  `agent_session` action with `provider: openai` (VX10) starts an Agents API session
  through a link; Batch for bulk work on a link or µ$.
- **subetha**: per-topic transforms choose a provider; optional moderation screening of published
  messages (operator-paid, priced per message); voice-note transcription with `gpt-transcribe`.
- **hashbin**: publish-time steps (alt text, summaries, translations, generated images) choose a
  provider; moderation as the first tier of dispute triage (replacing the OpenRouter plan's first
  call); optional sync of chosen pages into a user's vector store through their link, so
  ChatGPT/API file search can use them (disclose: vector stores are not ZDR-eligible).

## 12. Events from OpenAI and spend (OA9)

### 12.1 OpenAI webhooks into the fabric

subetha's provider-neutral Standard Webhooks ingest (AN9) gains `/v1/ingest/openai/<id>`. Unlike
Anthropic's, OpenAI endpoints can be created by API: with a link allowing it, DBA registers the
endpoint in the user's project (`POST /webhook_endpoints`, event types chosen by the user) and
hands the returned signing secret straight to subetha (write-only); otherwise the user pastes it.
subetha verifies signatures, rejects old timestamps and replays (`webhook-id`), and republishes
thin events (`openai.response.completed`, `openai.batch.*`, `openai.agent.session.*`,
`openai.safety.alert.created`) on the user's topic. Whether a link's service account may create
webhook endpoints is unverified; check before relying on it.

### 12.2 Spend in the joined view

The Sites page gains an "OpenAI" row: link status, this month's spend through DBA by payer (from
the broker ledger), and the project's hard limit as configured. Organization-wide usage needs an
admin key, which DBA never holds: `dba openai usage` runs on the user's machine with their own
admin key from the environment and prints the Usage/Costs API totals beside DBA's; nothing is
sent to DBA.

### 12.3 Overlaps

ChatGPT scheduled tasks overlap cronly and ChatGPT Sites overlap hashbin; the docs say plainly
when each is the better tool (§8, §14) instead of competing feature by feature.

## 13. OpenAI identity and agent traffic (OA10)

### 13.1 Linking a ChatGPT identity

Once admitted to the Sign in with ChatGPT trial (D29): "Link ChatGPT" on the account page runs
OIDC with PKCE against `https://auth.openai.com` (`openid profile email`), checks `iss`, `aud`,
nonce and `email_verified`, and stores `sub` (with the issuer) as a linked identity. No account is
created from it and DBA sign-in does not accept it (D27). Inside the plugin's consent flow DBA may
offer "Continue with ChatGPT" (nested inside DBA's own OAuth, as OpenAI documents) to link in the
same step. Unlinking is one click; the identity is also shown in the joined view.

### 13.2 In grants

- `require.openai_org: "<org id>"`: holds while the account has a verified, non-failing OpenAI
  link to that organization (§10.2 step 3 within the last 7 days).
- `require.chatgpt_workspace: "<workspace id>"`: a connector call is allowed only when it arrives
  with a validated OpenAI client certificate (§6.3) carrying that `openai/organization`. It
  restricts *where* a connector token may be used; it says nothing about the person.
- Both join `require.claude_org` (AN10) in the spec, vectors and all three verifiers.

### 13.3 Agent traffic on the sites

- The sites verify Web Bot Auth signatures (RFC 9421, keys from the agent's
  `/.well-known/http-message-signatures-directory`, cached; Cloudflare's verified-bot signal as a
  shortcut) in `packages/verify`, so it works for any signed agent, not only ChatGPT's.
- A request from a recognised agent browser may read and use a signed-in session, but DBA refuses
  **sensitive actions** from it: approving gates or enrollments, issuing `dba:*` credentials,
  creating API or agent keys, linking providers, changing payment or recovery settings. The page
  says "do this yourself on your device". hashbin, cronly and subetha apply the same rule to
  their key and payment pages. Audit rows record "via ChatGPT agent".
- **Deposits by an agent.** A dot paying with ChatGPT Wallet on our existing Stripe Checkout is
  the user's own money into their own balance, so it is allowed, but agent-signed deposits are
  capped per day (proposal: $50) and notified to the user at once through their usual channel.

## 14. Documents, pages and voice (OA11)

### 14.1 ChatGPT output → hashbin

The import, provenance and enhance facilities of AN11 accept ChatGPT sources: files from Work
(documents, spreadsheets, presentations, reports) and saved pages from ChatGPT Sites (no export is
documented: the user saves the HTML; if OpenAI documents an export or API, add it). Provenance
records source kind (`chatgpt.work`, `chatgpt.site`, `codex`), "made with ChatGPT/Codex", the
publishing account, hash and DBA's signed statement. Our servers never fetch from chatgpt.com.

### 14.2 Enhance

The enhance skill's porting table gains MCP Apps (`ui/*` bridge) and legacy `window.openai` calls
(`callTool` → direct site calls through the DBA frame, `setWidgetState` → hashbin storage,
`uploadFile` → hashbin upload, `requestCheckout` → removed). The reverse mode turns a hashbin page
into an MCP App resource served by the gateway, so it renders inside ChatGPT and Claude alike.

### 14.3 OpenAI features in hashbin apps without a key

Through the DBA frame (S16), a hashbin app may ask the broker for a **Realtime ephemeral secret**
(TTL ≤ 120 s to connect, `max_session_seconds` from the grant, `OpenAI-Safety-Identifier` per
viewer) or a Responses call; payer and limits come from the app's J5 manifest and the viewer's or
publisher's grant. Voice notes, live captions and spoken summaries become possible on hashbin.

### 14.4 ChatGPT plan usage in local tools

Per D27, only where tokens stay on the user's machine:

- **`dba` CLI** (open source, local; OpenAI allows DCR for such apps): `dba openai login` stores
  plan tokens in the OS keychain and uses them for local helpers (drafting app manifests and
  grants, explaining a credential); they never leave the machine and are never sent to DBA.
- **hashbin's AI host** (`ai.hashbin.page`) could add a "Sign in with ChatGPT" route beside its
  OpenRouter PKCE route, keeping tokens in the user's browser; as a remotely hosted app it needs
  the trial (D29), so it ships only if admitted.
- Separately and soon: the AI host's immutable entries pin GPT-4.1 and GPT-4o models that retire
  **2027-01-14**; hashbin must release a new entry with current models before then (its own
  STATUS; listed here because composite solutions depend on it).

## 15. Testing and local development (OA12)

No test talks to OpenAI. `test-utils/` gains fakes for `auth.openai.com` (WIF token exchange with
mapping rules incl. wildcard behaviour for the negative probe, Sign in with ChatGPT OIDC),
`api.openai.com` (Responses with usage and `429` limit errors, moderation, Realtime client
secrets, `webhook_endpoints`, Agents API sessions), a ChatGPT client (CIMD document, the stable
redirect, `resource`, simulated mTLS results, `openai/*` metadata, MCP Events subscribe and
challenge) and a Web Bot Auth signer (RFC 9421). The Standard Webhooks signer is shared with
AN12. Conformance vectors: per-provider workload JWTs, `require.openai_org` and
`require.chatgpt_workspace`, MCP Events signatures, Web Bot Auth accept/reject. The J9 local stack
runs the fake ChatGPT and Codex clients against every site. Live checks (owner, D29): a custom MCP
server in a test Business workspace, `codex mcp login`, a link in a test OpenAI organization
(including the probe), a webhook into subetha, an MCP Events subscription from Work.

## 16. Order of work and IDs

| ID | Phase | Repos | Depends on |
|----|-------|-------|------------|
| OA1 | ChatGPT/Codex clients on the authorization server; `offline_access`; mTLS-bound tokens; record fields (§6) | DBA | AN1 |
| OA2 | ChatGPT-ready site servers: explicit hints, `securitySchemes`, step-up, stable tools (§7.1) | all four | OA1, AN2 |
| OA3 | Shared plugin source with ChatGPT/Codex build, skills, MCP Apps domain, directory submission, Codex and admin guides (§7.2–7.3) | DBA, siblings | AN3, AN4; D29 for listing |
| OA4 | MCP Events adapter on the gateway and subetha (§8) | subetha, DBA | OA2, J7 |
| OA5 | Agents: Responses sample, Agents API, CI recipe, Codex cloud network secrets (§9) | DBA, CLI | OA1, AN5 |
| OA6 | Provider-keyed links, OpenAI links, negative probe (§10) | DBA | AN6; D29 for issuer enablement |
| OA7 | OpenAI adapter on the shared broker, `openai:*` grants, keyless operator access, hygiene (§11.1–11.3) | DBA | OA6, AN7 core; D29 |
| OA8 | Site features: cronly `ai` action, background, sessions, Batch; subetha transforms/moderation/transcripts; hashbin steps/moderation/vector sync (§11.4) | cronly, subetha, hashbin | OA7, J6 |
| OA9 | OpenAI webhooks into subetha; OpenAI row in the joined view; `dba openai usage` (§12) | subetha, DBA | OA6, AN9 ingest |
| OA10 | ChatGPT identity link, `require.openai_org`, `require.chatgpt_workspace`, Web Bot Auth and agent rules, agent deposits (§13) | all four | OA1, OA6; D29 for Sign in with ChatGPT |
| OA11 | ChatGPT sources in import/provenance/enhance, Realtime secrets via the frame, local plan usage (§14) | hashbin, DBA, CLI | AN11, OA7 |
| OA12 | Fakes, vectors, local stack, live checks (§15) | DBA | alongside each phase |

Progress is recorded in task B14 (and B17 for the shared pieces) and in each sibling's
TASKS.md. hashbin's AI host model refresh (§14.4) is due before 2027-01-14 regardless of this plan.

## 17. Cost and pricing (D37)

The operations are members of the D37 families ([vendor_integrations.md](vendor_integrations.md)
§6), shared with B13: `connector_token`, `gateway_call`, `link_token`, `broker_fee` (charged on
every payer), operator-paid tokens at `ceil(1.64 × list cost) + fixed` plus the moderation
pre-check, `realtime_secret`, moderation per message, subetha `ingest_delivery` and
`mcp_event_delivery`, hashbin `import`; counts in `OPERATIONS` and `src/cost-counts.test.js`.
Link probes are a bounded operator cost.

## 18. Open decisions and later ideas

- **D29 — OpenAI registrations and terms** (ops/legal): the operator's OpenAI organization and a
  project with a hard spend limit; WIF enablement of `https://devicebasedauth.org/workload` as a
  custom issuer (support request; confirm ES256 or add RS256); Plugin Directory submission
  (verified organization, domain challenge, reviewer account, test cases, video); the Sign in with
  ChatGPT trial application (identity linking; plan usage for hashbin's AI host); legal review of
  the operator-paid broker against the Services Agreement's no-reselling clause (it offers site
  features, not raw API access — confirm), and of Terms/Privacy on all four sites naming OpenAI as
  a processor, ChatGPT identity links, workspace ids, MCP Events subscriptions and agent-traffic
  rules (L11).
- **Beta and unverified exposure.** MCP Events, the Agents API, Sign in with ChatGPT, ChatGPT
  Sites, WIF custom issuers and mTLS validation on Workers are each behind a feature flag with a
  fallback (OAuth without mTLS binding, µ$ instead of a link, cronly instead of event-triggered
  tasks), so a change on OpenAI's side degrades rather than breaks a solution.
- Later: ChatKit for hashbin apps if a JavaScript server path appears; embeddings-based hashbin search; subetha voice calls
  through Realtime SIP; gpt-oss on Workers AI as a cheaper µ$ fallback (check current
  availability); a Codex `@codex review` rule pack for repositories that use the sites.
