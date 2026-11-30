# Vendor integrations: shared foundations and combined order (plan)

Status: **wave 0 in progress** (STATUS B17; decision D36, prices D37; progress in §9). Written 2026-11-29 to be picked up
cold. It combines the five vendor plans into one programme:
[github_integration.md](github_integration.md) (B12, GH1–GH9),
[anthropic_integration.md](anthropic_integration.md) (B13, AN1–AN12),
[openai_integration.md](openai_integration.md) (B14, OA1–OA12),
[microsoft_integration.md](microsoft_integration.md) (B15, MS1–MS14) and
[google_integration.md](google_integration.md) (B16, GO1–GO15, with
[google_capabilities.md](google_capabilities.md)). Like them it spans DBA, `hashbin.org`, `cronly`
and `subetha` and builds on [joined_accounts.md](joined_accounts.md) (B11: J2 service credentials,
J5 app manifests, J6 job credentials, J7 site events, J8 conventions, J9 local stack).

**What this plan owns.** The design and build order of every piece that two or more vendors share,
under the IDs VX1–VX15. The vendor plans keep their vendor facts (capabilities, registrations,
limits, vendor-only surfaces) and their owner decisions (D21, D24, D27, D30, D33), which this plan
does not change. Where a vendor plan and this plan disagree about a shared piece, this plan wins
(STATUS still wins over both); §7 lists the names it changes.

## 1. Goal

Build each shared piece **once, vendor-neutral**, so that a vendor becomes an adapter (a
descriptor plus a few functions) rather than a copy of the machinery. The test of success: adding
a sixth vendor (Slack, GitLab, AWS, …) touches the provider registry, one adapter per foundation it
uses and its vendor-only surfaces, and nothing else.

## 2. Decisions (D36, owner, 2026-11-29)

| Question | Choice |
|----------|--------|
| How the combined plan relates to the vendor plans | **This plan owns the shared pieces** (design and order); vendor plans point at the VX IDs from their "shared" tables. |
| Prices for vendor operations | **One price per operation family** (§6), set from the costliest vendor's worst case and passing the floor rule for every member. Folds D22, D25, D28, D31 and D34 into one decision, **D37**. A vendor's own per-call charge (so far only Google's Workspace Scaled Tier from 2027-04-01) is added only on the routes that incur it, listed as a pass-through. No client- or vendor-specific surcharge otherwise. |
| First slice | **The no-registration slice** (§5, wave 0): workload issuer and links, workload trust policies, the AI-client authorization server and the four sites as connectors. Nothing in it waits on D23, D26, D29, D32 or D35. |

Design rules this plan adds, so the foundations stay one implementation:

- **Vendor-named surfaces, shared handlers.** Routes keep readable vendor paths
  (`/api/v1/github/proxy/…`, `/api/v1/microsoft/routes`) and grant keys keep vendor names
  (`require.github`, `require.entra`, …), but each family is served by one handler factory or one
  evaluator fed by the adapter. Every route is still declared literally in `API_ROUTES`.
- **Immutable ids everywhere.** Repositories, tenants, users, drives, files and groups are matched
  by the vendor's immutable id; names are display only (all five plans already say so).
- **Every beta behind a flag with a fallback** (all five plans), in one flag registry (VX1).
- **Nothing a vendor trusts is signed by DBA's main issuer** (AN6's reasoning), and **no vendor
  secret reaches a sibling**; siblings get short-lived, operation-scoped tokens from DBA.

## 3. Common abstractions found

Each row is a piece that recurs; cells name the vendor phases that need it. "—" = not needed.

| ID | Abstraction | GitHub | Anthropic | OpenAI | Microsoft | Google |
|----|-------------|--------|-----------|--------|-----------|--------|
| VX1 | Provider registry: adapters, instances, flags | `github_host` | betas | betas | clouds, previews | regions, previews |
| VX2 | Workload issuer, provider links, keyless operator access | — | AN6; AN7 client auth | OA6; OA7 operator | MS2; MS1 FIC | GO2; GO1 operator |
| VX3 | Operator-app data-platform core: consent, token store, handout, proxy | GH1 | — | — | MS1 | GO1 |
| VX4 | Event routes at DBA, ingest at subetha, signed outbound events | GH4 | AN9 | OA4, OA9 | MS4 | GO4 |
| VX5 | Workload trust exchange (vendor-signed token → workload credential) | GH3 | (via GH3) | (via GH3) | MS10 | GO10, GO9 |
| VX6 | AI-client authorization server, client registry, inbound assertions | — | AN1, AN10 | OA1 | MS7 clients, SSO | GO7, GO8, GO9, GO11 clients |
| VX7 | Linked identities, org requirements, group gates, offboarding, SSF | GH2, GH7 | AN10 | OA10 | MS3 | GO3 |
| VX8 | Tool catalogs, site connectors, gateway, plugin builds, low-code connectors | GH9 | AN2–AN4 | OA2, OA3 | MS7, MS8 | GO7, GO9 |
| VX9 | Agent credentials and per-host recipes | GH9 | AN5 | OA5 | MS10 | GO7, GO9 |
| VX10 | Model broker core, adapters, AI site features, spend rows | — | AN7–AN9 | OA7–OA9 | MS11 | GO13, GO14 |
| VX11 | cronly provider actions, subetha transport modes | GH6 | — | — | MS5, MS6 | GO5, GO6 |
| VX12 | Import, provenance, sync, living documents, enhance | GH5 | AN11 | OA11 | MS13 | GO12 |
| VX13 | Embedded surfaces, shared origins, agent-traffic rules | GH §9.4 | AN4 §7.3 | OA10 | MS6, MS9 | GO8, GO11 |
| VX14 | Fakes, vectors, local stack, live-check lists | GH §14 | AN12 | OA12 | MS14 | GO15 |
| VX15 | Prices, registrations, Terms/Privacy | D22, D23 | D25, D26 | D28, D29 | D31, D32 | D34, D35 |

**Vendor-only work** (no second vendor needs it; stays in its plan, built on the foundations):
GitHub App registration and JWT, Sigstore attestations, secret scanning (GH8), Pages guidance;
Claude Linked billing, Managed Agents vault CLI, MCPB extension, artifact runtime porting rows;
ChatGPT mTLS binding, Sign in with ChatGPT and plan usage in local tools, Realtime secrets, ChatGPT
Wallet deposits, vector-store sync; Entra External MFA, Teams app and bot, Copilot app package and
connector, Power Platform certification, Office add-in, SPFx, Event Grid, winget and the Windows
agent registry; Google domain-wide delegation, Workspace add-on and Studio, Apps Script library,
Sheets functions, AppSheet and Data Studio guides, Connected Apps, DBSC, the digital-credential
gate, Android and Chrome samples, Firebase OIDC and keyless FCM.

## 4. The shared foundations

Each section says what is built once, the **adapter contract** a vendor fills in, and which vendor
parts remain. Module paths are proposals; follow existing layout (`src/services/`, `src/api/`,
`packages/verify`) where it fits better.

### VX1 Provider registry

`src/providers/registry.js` plus one descriptor per vendor (`github.js`, `anthropic.js`,
`openai.js`, `microsoft.js`, `google.js`). A descriptor is data, read by every other foundation:

- `id`, display name, **instance key** (GitHub `github_host`, Microsoft cloud, Google/Vertex
  region; v1 ships one instance each, the key exists so GHES, sovereign clouds and regions are
  additions, not rewrites).
- First-party enforced audience (`github.com`, `graph.microsoft.com`, `googleapis.com`) with its
  **action → vendor permission/scope** table and **resource parsers** (`repo:<id>`, `drive:<id>/
  path:<glob>`, `sheet:<id>/range:<A1>`, …) — the tables in GH §6.1, MS §6.4, GO §6.4.
- Model families served (`claude`, `openai`, `gemini`) and link kinds offered (VX2).
- Error mapping to `{ error, code: "<vendor>_<status>", <vendor>: {…} }`, throttling headers.
- **Feature flags** for each beta or unverified item with its fallback (the "preview and
  unverified exposure" lists in each plan), one table, readable on a status endpoint for support.

Spec: the grant-language additions (resource forms, `require.*`, `wl.*`, `sub_<vendor>`) are
written once per family in `spec/credential.md`, with vendor tables beneath.

### VX2 Workload issuer, provider links, keyless operator access

Built once from AN6/OA6/MS2/GO2:

- **Issuer** `https://devicebasedauth.org/workload`, own discovery and JWKS, ES256 keys plus RS256
  keys used only for audiences that need them (Entra always; OpenAI if it refuses ES256), rotated
  like issuer keys (S9), two published during rotation, within Entra's 100-key and Google's 8-key
  (uploaded JWKS) limits.
- **Subjects**, all DBA-generated: `dba:acct:<account>:link:<link id>` for links,
  `dba:operator:<vendor>` for the operator's own access, `dba:probe:<random>` for probes. `aud`
  is per vendor and never shared (Anthropic per its WIF reference, `…/workload/openai`,
  `api://AzureADTokenExchange`, the Google provider resource name). Lifetime ≤ 5 minutes, unique
  `jti`, no user-supplied value in any claim.
- **Link record** in AccountDO: `{ id, provider, kinds[], target (org/project/tenant/pool ids),
  allowed operations, monthly cap, status: verifying | live | needs_attention | at_limit |
  refused, verified_at, probed_at }`.
- **Lifecycle**, one state machine: create → show issuer/audience/subject and vendor setup
  snippets (adapter: Console steps, OpenAI dashboard steps, `az`/Bicep, `gcloud`/Terraform) →
  verify (exchange plus a harmless call; adapter supplies the call and a retry window, 15 minutes
  for Entra's `AADSTS70021`) → **negative probe** (adapter policy: weekly for Anthropic, OpenAI and
  Google; at creation only for Entra's exact matching) → live → `<vendor>.link_failed` /
  `.link_limited` J7 events → delete.
- **Link token service** `POST /api/v1/links/<id>/token` (J2 service token or J6 job credential):
  mint, exchange, cache for the vendor token's lifetime, return only for an operation the link
  allows. Siblings never see the workload JWT. One `link_token` price (§6).
- **Operator access** uses the same signer: client assertion for DBA's Claude OAuth app, the
  OpenAI operator payer, the Entra operator app's FIC, Google operator service accounts (Chat app,
  Pub/Sub, Vertex, FCM). The only operator vendor secrets left are the GitHub App's private key,
  client secret and webhook secret and the Google OAuth client secret, for which those vendors
  offer no keyless form.
- **Never**: store a user's vendor API or admin key, ask for admin scopes on DBA's behalf, mint for
  a link the account does not own.

Adapter contract: `audience(link)`, `exchange(jwt, link)`, `verifyCall(token, link)`,
`probePolicy`, `setupSnippets(link)`, `kinds`.

### VX3 Operator-app data-platform core

Built once from GH1/MS1/GO1, in whichever of them is registered first (expected GH1):

- **`ProviderDO` base** (`GitHubDO` per host+installation, `MicrosoftDO` per tenant, `GoogleDO`
  per account or domain) with: install/consent records (admin consent per tenant, granted scopes
  under granular consent), the **encrypted token store** (per-account derived keys, as cronly's job
  secrets; adapter option for Google's DPoP-bound refresh tokens), handed-out token records for
  early revocation (GitHub), membership cache (VX7), route records and queue (VX4), renewals.
- **Incremental consent "menu"**: request only the permissions the grant being set up needs;
  shared refusal codes `<vendor>_scope_missing`, `<vendor>_admin_consent_required`,
  `<vendor>_not_installed` with a "grant more" link.
- **Handout** `POST /api/v1/<vendor>/token`: online grant check, vendor token narrowed as far as
  the vendor allows; refused with `<vendor>_grant_too_narrow_for_token` when the grant has
  resources finer than the token can carry.
- **Proxy** `ANY /api/v1/<vendor>/proxy/…`: host allow-list; a **request matcher** from the
  descriptor (method + path template → action + resource extractor); sub-request checks for
  `$batch` and an operation allow-list for GraphQL; size cap with per-started-MiB pricing; ETags
  and caching; honours `Retry-After` and refuses with 429 `<vendor>_throttled` rather than looping;
  never forwards `Authorization` to upload-session URLs; vendor errors passed through in the
  VX1 shape; an identifying `User-Agent`.
- Billing on both: reserve the maximum, charge after, `?dry_run=1`.
- Revoking a DBA grant deletes the refresh token or revokes handed-out tokens where the vendor
  can; vendor-side revocation (uninstall, consent removal, `invalid_grant`) marks dependent grants
  unusable and notifies.
- Account-kind feature tables (GitHub user/org, Microsoft work/personal, Google personal/
  Workspace) drive what the UI offers.

Adapter contract: `authorize/callback`, `refresh`, `mintNarrowToken(grant)`, `matchRequest(req)`,
`revoke`, plus the VX1 tables. Vendor parts: App JWT and installation flow (GitHub), FIC client
assertion and admin consent (Microsoft), client secret, Picker and DPoP binding (Google).

### VX4 Event routes, ingest and signed outbound events

**(a) Routes at DBA** (GH4, MS4, GO4), where DBA owns the vendor subscription:

- **Route record**: `{ source, event types, filters, destinations[]: subetha topic | cronly
  trigger | signed webhook, owner, budget }`, API `POST /api/v1/<vendor>/routes`.
- **Receive** (adapter verifier: GitHub HMAC, Graph validation echo + `clientState`, Pub/Sub
  OIDC token, Google channel token) → dedupe on the vendor delivery id → acknowledge within the
  vendor's deadline (Graph 3 s) → queue in the `ProviderDO` → alarm: enrich through the VX3 proxy
  with the route owner's grant → trim to a ≤ 2 KiB J7 site event `<vendor>.<object>.<action>` →
  deliver (cronly by a DBA-signed `cronly:run`, subetha with the J7 events credential, webhooks as
  `site-event+jwt`). One `provider_event` price per routed delivery.
- **Subscription manager**: renew at two-thirds of the adapter's lifetime from the hourly cron;
  lifecycle signals (reauthorize, removed, missed) and catch-up from a cursor (Graph delta, Gmail
  history id, Calendar sync token). One `provider_watch` monthly price per route that needs
  renewals. Unrouted deliveries (GitHub only) are bounded operator cost.

**(b) Ingest at subetha** `/v1/ingest/<provider>/<id>` (AN9, OA9, MS §8.3, GO §8.3, GH §8.2),
one framework with verifier plug-ins: Standard Webhooks (Anthropic, OpenAI), Event Grid handshake +
CloudEvents (Azure), Pub/Sub OIDC (Google), GitHub HMAC (replaces GH's `/in/github/<token>`).
Secrets are write-only; thin events are republished on the user's topic; OpenAI endpoints may be
registered by API through a link (OA §12.1). cronly's own GitHub-verified triggers (GH §8.2) stay,
using the same verifier module.

**(c) Signed outbound**: the Standard Webhooks signer/verifier lives in `packages/verify` and also
serves MCP Events deliveries (OA4) and signed webhooks, so subetha and DBA share one
implementation and one vector file.

### VX5 Workload trust exchange

From GH3, MS §13.1 and GO §14.1/§12.2: **one endpoint** `POST /api/v1/workload/token` (PUBLIC,
RFC 8693 shape) and one **trust policy** record `{ kind, issuer, immutable-id matchers,
conditions, grants, budget, token_lifetime_s, bearer_allowed }`.

- Issuer adapters: `github` (Actions JWKS, enterprise issuers, `repository_id`, `ref`,
  `environment`, `workflow_ref`, fork rules), `entra` (per-tenant issuer, app role
  `Workload.Exchange` on DBA's operator app API, `oid`, `azp`), `google` (service account unique
  id, SPIFFE Agent Identity, Apps Script client id + user `sub`). Later: GitLab, Azure DevOps,
  Cloud Build.
- Shared: JWKS cache, `aud`/`exp`/skew, `jti` replay cache, exactly-one-policy match, policy
  create/widen as a sensitive change, ephemeral P-256 key → workload credential with
  `wl.<kind>`, bearer form (one audience, ≤ 5 minutes) only where the policy allows it (curl-only
  steps, Apps Script), no device rent, one `workload_exchange` price.
- `setup-dba` and `dba workload token` are generic; the GitHub Action ships first.

### VX6 AI-client authorization server, client registry, inbound assertions

From AN1, OA1, MS §10.1, GO §11–§12 and §15.4:

- **Known-client registry** `src/auth/known-clients.js` (data): CIMD URL or id, display name,
  redirect patterns, public or confidential, refresh policy (rotate | stable), binding (none |
  client-certificate CA), consent copy. Entries: Claude, Claude Code (loopback), ChatGPT (CIMD,
  stable redirect, mTLS CA), Codex (loopback), Antigravity (CIMD), Gemini CLI (DCR loopback),
  declarative agents (DCR with secret, Teams redirect), Copilot Studio and Power Platform,
  Gemini Enterprise, Connected Apps (stable refresh), Data Studio, Firebase, the DBA CLI's CIMD
  document, the Workspace add-on (internal).
- **Server**: CIMD with fetch safeguards; DCR for public and confidential clients (hashed,
  rotatable secrets); a **Clients** page for hand-registered confidential clients;
  `offline_access`; one `resource` per site MCP URL plus the gateway, read from J8 discovery;
  RFC 9207 `iss`; step-up `scope` in `401`; no subrequests on the token hot path; `email` only
  once userinfo returns a verified address.
- **Connector records** (AN §5.2): one consent for many audiences, one Revoke, `svc: "connector"`
  `at+jwt`, per-client flags (stable refresh, CA binding, ChatGPT workspace id), spec + vectors.
- **Inbound assertion exchange**, one module at the token endpoint with adapter-defined grant
  types: Claude/IdP ID-JAG (`jwt-bearer`, AN10), Entra SSO (RFC 8693, MS §10.1), and the same rule
  applied to Workspace add-on ID tokens (GO §12.1). The rule: the assertion only maps to an
  **existing linked identity** (VX7) with an **existing connector record**; it never creates an
  account or a grant; resulting tokens last 15 minutes.
- **Client-certificate binding** (`cnf` naming a CA) is a general mechanism; ChatGPT is its first
  user, behind the Workers mTLS spike (OA §6.3).

### VX7 Linked identities, org requirements, group gates, offboarding, security signals

From GH2/GH7, AN10, OA10, MS3, GO3:

- **Identity link record** `{ provider, instance (host, tid, issuer), immutable id, display
  (login, UPN, email), kind, linked_at }`; at most one DBA account per identity; relinking needs
  an unlink and notifies both; a Clerk sign-in through a vendor is never a link, only an offer to
  link. The joined view gains one `identities` object; siblings read it with `dba:identity:read`;
  `sub_<vendor>` appears in a credential only when a grant asks (`require.subject`).
- **Org requirements**: `require.github`, `require.entra`, `require.google`,
  `require.claude_org`, `require.openai_org` keep their names but share one evaluator in
  `packages/verify` (online against the membership cache; offline deny unless a fresh B7
  confirmation is presented) and one vector file `spec/vectors/org-requirements.json`.
  `require.chatgpt_workspace` is different in kind (where a call came from, not who the person
  is) and is checked by the VX6 binding, not the cache.
- **Membership cache** interface `member(provider, org, group?, role?, identity) → { member,
  as_of }` fed by adapters: GitHub org/team webhooks, Graph subscriptions on groups and users,
  Google Directory or Cloud Identity checks, link and assertion freshness for Claude/OpenAI.
- **Offboarding**: membership lost → revoke or un-confirm per policy → notify the chosen topic.
- **One group gate kind** `group` (B7) `{ provider, org, group, n }` replaces the three separately
  named gates (GitHub team, Entra group, Google group).
- **Shared SSF receiver** `POST /api/v1/ssf/<provider>` (RFC 8417; Google RISC now, Entra if it
  ever transmits).

### VX8 Tool catalogs, connectors, gateway, plugin builds

From AN2–AN4, OA2–OA3, MS §10.1/§13.2, GO §11.1/§12.2, GH §13:

- **One tool catalog per site** (`tools.json`, vendored into DBA): name, input schema, all three
  annotations explicit, `securitySchemes`, which fields carry third-party content, MCP App
  resource, invoking/invoked strings, and the stability rule (a name never changes meaning;
  removals answer with an error through a deprecation window). One pass per site serves Claude,
  ChatGPT, Copilot, Antigravity and Gemini CLI at once (AN2 + OA2 together).
- **Gateway** `/mcp/all` generated from the catalogs, with drift tests.
- **Plugin source** with four builds, all hook-free: Claude (gateway + four sites),
  ChatGPT/Codex (gateway only), Microsoft 365 app package (declarative agent, `agentSkills`),
  Antigravity plugin + Gemini CLI extension. Skills have one source; `scripts/publish-skills.mjs
  --provider anthropic|openai`. MCP Apps on `ui.devicebasedauth.org`.
- **Low-code connectors** from each site's OpenAPI and the Clients page: Power Platform and Logic
  Apps custom connectors, Data Studio community connectors.
- **Directory review kit**, reused for every listing: a funded reviewer account with no gates,
  revocable after review; positive/negative test cases; a video; privacy/terms/support URLs. The
  listings themselves are vendor ops steps (VX15).

### VX9 Agent credentials and recipes

From AN5, OA5, MS §13.3, GO §11.2/§12.2: agent keys `dbag_` (bound to a connector record's grants,
30-day default, revocable), one **permission-policy generator** from annotations with per-host
output (Managed Agents policies, Responses `require_approval`, Codex `enabled_tools`), and recipes:
Managed Agents vaults, Codex cloud network secrets, the Agents API (re-check first), Foundry
Agent Service custom OAuth, ADK `McpToolset`, AppSheet webhooks, Key Vault. Self-hosted agents use
device credentials (`dba mcp`, `dba headers`); CI uses VX5.

### VX10 Model broker core, adapters, AI site features, spend rows

From AN7/AN8, OA7/OA8, MS11, GO13/GO14:

- **Core**: audiences `claude`, `openai`, `gemini` with common grant fields (`models`, max output
  tokens, `tools` allow-list off by default, `billing` order, `link`, `limits`); payer resolution
  over `linked` (Anthropic Linked billing only), `link` (any VX2 link whose adapter serves that
  model) and `balance` (operator-paid, µ$); a max-cost estimator per adapter (token counting
  endpoint, else a byte bound); reservation; a ledger row with tokens, payer and price; the broker
  fee always charged; shared refusal codes; never a silent move to `balance`; streaming
  pass-through; no prompt or output logged.
- **Hygiene policy**, shared: site content as data blocks, tools off unless granted, structured
  output for anything that drives an action, per-account HMAC as the vendor's end-user id
  (per-vendor key), operator-paid screening where the vendor offers it, vendor retention switches
  off on operator-paid calls.
- **Adapters** (model family × route):

| Family | Operator (`balance`) | User's own (`link` / `linked`) |
|--------|----------------------|--------------------------------|
| `claude` | Anthropic API (operator org) | Linked billing; Anthropic link; Azure link → Foundry; Google link → Vertex |
| `openai` | OpenAI API via WIF (`dba:operator:openai`) | OpenAI link; Azure link → Foundry |
| `gemini` | Vertex via WIF (`dba:operator:google`) | Google link → Vertex |

  Sessions, batches, Realtime secrets and agent runs are adapter extensions on the same core.
- **Operator-paid price**: `ceil(1.64 × list cost) + fixed`, list costs per model in
  `cost-policy.js`.
- **Site features**, provider-neutral: cronly `ai` action (`provider`, model, prompt template,
  input, output schema); one cronly **`agent_session`** action with `provider: anthropic | openai`
  (replaces the separately named `claude_session` and `openai_session`); subetha per-topic
  transforms and moderation; hashbin publish-time steps and dispute-triage screening.
- **Spend rows**: one Sites-page row component per vendor: link and consent status, month spend by
  payer from the broker ledger, proxy and event spend, and vendor-side cost where reachable
  (Anthropic usage API on a link, Azure Cost Management, Google budget notifications; OpenAI only
  through the local `dba openai usage`).

### VX11 cronly provider actions and subetha transport modes

From GH6, MS5/MS6, GO5/GO6:

- **cronly**: the `github`, `microsoft` and `google` actions are one framework: an operation table
  (operation → proxy method, path template, body mapping), the job's J6 credential, the shared
  states "needs approval", "needs scope", "needs admin consent", "needs installation", a raw
  allow-listed operation, and template token expansion only for handout grants.
- **subetha**: one transport-mode framework: `webhook` (a write-only URL the user creates: Teams
  Workflows, Google Chat incoming webhooks), `app` (Teams feed or bot, Google Chat app), `as_me`
  (VX3 proxy with the user's grant: Teams, Google Chat, GitHub comments), and mail `outlook` /
  `gmail`. Shared: escaping, mention neutralisation unless allowed, per-channel rate limits and
  digests, card rendering (Adaptive Cards, Chat cards, Markdown), inbound → topic for app modes.
  One `chat_delivery` price per mode.

### VX12 Import, provenance, sync, living documents, enhance

From GH5, AN11, OA11, MS13, GO12, all in hashbin:

- **Source adapter** `{ kind, resolveFixedVersion, fetch (via the VX3 proxy or a user-side file),
  provenanceFields }`. Sources: GitHub (commit SHA, release, Gist, Actions `wl`), Claude artifacts
  and Files API output, ChatGPT Work and Sites, Codex, OneDrive/SharePoint (item + eTag), Drive and
  Photos (file + revision), AI Studio and Gemini Canvas. AI-vendor origins are never fetched by our
  servers; embedded vendor API keys are refused.
- **One DBA-signed provenance statement** format (spec + vectors), shown on the page; Sigstore
  verification is a GitHub-only extra.
- **Sync** = a VX4 route → `hashbin:import:run`. **Living documents** = cronly + VX10 broker +
  alias + subetha notice. **Publish back** adapters: GitHub deployment/status, OneDrive/SharePoint
  upload, Drive file.
- **Enhance** skill and `hashbin enhance --check` with one porting table whose rows come from the
  vendors (Claude runtime calls, MCP Apps and `window.openai`, `GEMINI_API_KEY`).

### VX13 Embedded surfaces, shared origins, agent traffic

- One **shared-origin list** in the frame (`packages/browser-sdk/frame/origins.js`): `github.io`,
  `*.sharepoint.com`, `*.googleusercontent.com`, warned on approval.
- One rule for every embedded UI (MCP Apps, Teams and Chat cards, add-ins, extensions):
  **approvals and gates only on devicebasedauth.org**, never in a surface a model or host can
  script.
- **Agent traffic**: a Web Bot Auth (RFC 9421) verifier in `packages/verify` with a known-agent
  directory (`chatgpt.com`, `agent.bot.goog`), one list of **sensitive actions** refused to agent
  browsers on all four sites, audit rows naming the agent, and the agent-deposit cap (OA §13.3).

### VX14 Fakes, vectors, local stack

`test-utils/fakes/` built from reusable parts, replacing five separate fake sets:

- **Fake OIDC issuer** (JWKS, configurable claims): Actions tokens, Google ID and Pub/Sub tokens,
  Entra tokens, Claude ID-JAG, Sign in with ChatGPT.
- **Fake OAuth server** (code + PKCE, refresh rotation, revoke, DPoP option, granular consent).
- **Fake STS** with a rule matcher (exact, trailing wildcard, CEL subset) for all four WIF
  exchanges, so the negative probe is tested once.
- **Standard Webhooks signer**, **fake MCP client driver** run with each VX6 registry profile, and
  per-vendor API fakes driven by the VX1 descriptors.
- **Vectors** per abstraction, each run by the JS, Python and Go verifiers: per-vendor workload
  JWTs, `wl.<kind>`, connector tokens, org requirements, provenance, SSF events, Web Bot Auth,
  Standard Webhooks.
- The J9 local stack runs every fake client against every site. Live checks stay per vendor
  (owner), listed in each plan.

### VX15 Prices, registrations, Terms/Privacy

- **Prices**: §6 (D37).
- **Registrations** stay per vendor (D23, D26, D29, D32, D35); they are independent and can run in
  parallel. Each unblocks the wave-2 items in §5 named against it.
- **Terms/Privacy (L11)**: one pass over all four sites covering what every vendor brings: linked
  identity ids, encrypted vendor refresh tokens, membership caches, vendor content through the
  proxy, vendors as processors or subprocessors, provenance, agent-traffic rules, plus each
  vendor's specific clause (Google Limited Use, Linked-billing disclosure, OpenAI no-reselling
  review).

## 5. Combined order of work

| Wave | Build | Delivers or unblocks | Waits on |
|------|-------|----------------------|----------|
| **0** | VX1 registry skeleton; VX14 fake issuer, STS, Standard Webhooks signer, client driver | Every later test | — |
| 0 | VX2 issuer, link records and lifecycle, link token service; adapters Google, Azure, Anthropic | GO2, MS2, AN6 | — (OpenAI adapter waits on D29 issuer enablement) |
| 0 | VX5 exchange with `github` and `google` kinds; `setup-dba` | GH3, GO10 | — (`entra` kind needs the operator app to exist, not its verification) |
| 0 | VX6 server, known-client registry, connector records (no mTLS yet) | AN1, OA1, MS7 clients, GO7 clients | — |
| 0 | VX8 tool catalogs and one connector pass per site | AN2, OA2 | J8 |
| 0 | VX4(b) ingest framework with GitHub and Standard Webhooks verifiers; cronly GitHub triggers; VX11 `webhook` mode (Teams Workflows, Google Chat) | GH §8.2, AN9/OA9 ingest, MS6 and GO6 first modes | J7 |
| **1** | D37 family prices | Everything billable below | owner |
| 1 | VX8 gateway and the four plugin builds (unlisted); VX9 agent keys and recipes | AN3, AN4, OA3, MS7 package, GO7 builds, AN5, OA5 | D37 (`gateway_call`) |
| 1 | VX10 core with link payers (Anthropic, Azure → Foundry, Google → Vertex); cronly `ai` and `agent_session` | AN7 (link part), MS11, GO13 (link part), AN8/OA8/GO14 on links | D37 |
| 1 | VX7 records, joined view, evaluator, cache interface, `group` gate, SSF receiver | GH2/GH7, MS3, GO3, AN10 frameworks | J3 |
| **2** | VX3 core, proven on the first operator app registered; then the others | GH1, MS1, GO1 | D23 / D32 / D35 |
| 2 | VX4(a) routes and subscription manager per registered vendor; VX11 cronly actions and `app`/`as_me` modes | GH4, MS4, GO4, GH6, MS5, MS6, GO5, GO6 | VX3 for that vendor |
| 2 | VX10 operator payers | AN7 Linked billing, OA7, GO13 operator | D26 / D29 / D35 |
| 2 | Vendor identity instances on VX7 (GitHub OAuth, Entra, Google, EMA, Sign in with ChatGPT) | GH2, MS3, GO3, AN10, OA10 | each vendor's registration |
| 2 | Listings with the VX8 review kit | AN4, OA3, MS7, GO7 listings | each vendor's registration |
| **3** | VX12 sources as their vendors land; VX13 Web Bot Auth and sensitive actions; MCP Events (OA4) on the VX4 signer | GH5, AN11, OA11, MS13, GO12, OA10, GO11 agent rules | VX3, VX10 |
| 3 | Vendor-only surfaces (§3 list) | GH8, MS6 Teams app, MS8–MS9, MS12, GO8–GO9, GO11, … | their vendor plans |

**Proof of wave 0** (one CI-executed sample against the local stack): a GitHub Actions workflow
with no stored secret publishes to hashbin, schedules a cronly check and notifies through subetha
into a Teams Workflows URL and a Google Chat webhook; the fake Claude and ChatGPT clients connect to
all four sites with one consent; a Google link and an Azure link each return a verified token and
refuse the probe subject.

Record progress in STATUS B17 for VX items and in B12–B16 for vendor phases; a commit that
finishes a VX item that delivers a vendor phase updates both rows.

## 6. Prices by operation family (D37)

Each family has one price, set from the costliest member's worst case and checked by the floor rule
(`price × 0.92 ≥ 1.5 × worst-case cost`) for every member. `OPERATIONS` keeps one entry per member
(the counts differ), all pointing at the family price; `src/cost-counts.test.js` checks each.

| Family | Members (from the vendor plans) |
|--------|----------------------------------|
| `provider_token` | `github_token`, `graph_token`, `google_token` |
| `provider_proxy` (per call; per started MiB above the cap; `$batch` per sub-request) | `github_proxy`, `graph_proxy`, `google_proxy` |
| `provider_event` (per routed delivery) | `github_event`, `graph_event`, `google_event` |
| `provider_watch` (monthly per route) | `graph_subscription`, `google_watch` |
| `link_token` | `anthropic_link_token`, `openai_link_token`, `azure_link_token`, `google_link_token` |
| `workload_exchange` | `workload_issue`, `entra_exchange`, `google_exchange` |
| `identity_exchange` | `ema_exchange`, Entra SSO exchange |
| `trust_change` | `github_trust_policy`, `github_link`, other link and policy writes |
| `connector_token`, `gateway_call` | as AN §16 |
| `broker_fee` (always, any payer) | `claude_broker`, `openai_broker`, `foundry`, `gemini` |
| operator-paid tokens | `ceil(1.64 × list cost) + fixed` per model |
| subetha `ingest_delivery` | Anthropic, OpenAI, Azure, Google, GitHub ingest; `mcp_event_delivery` |
| subetha `chat_delivery` (per mode) | `teams_delivery`, `google_chat`, `outlook`, `gmail`, GitHub transport |
| hashbin `import` | `artifact_import`, `microsoft_import`, `google_import`, GitHub import |
| vendor-only | `realtime_secret`, `entra_mfa`, `digital_credential`, Copilot connector items, moderation per message, vector-store sync |
| operator costs (bounded, monitored) | unrouted GitHub webhooks, secret scanning, RISC events, link probes |

Pass-through: Google Workspace Scaled Tier per-call charges, only on routes that need that tier.

## 7. Changes to the vendor plans (made with this plan)

- Each vendor plan's header points here; its shared-pieces table names the VX ID for each row.
- The Actions exchange `POST /api/v1/github/oidc` becomes the generic
  `POST /api/v1/workload/token` (VX5); `dba github oidc` stays as CLI shorthand.
- subetha's GitHub inbound `/in/github/<token>` becomes `/v1/ingest/github/<id>` (VX4).
- The GitHub team, Entra group and Google group gates are one gate kind `group` (VX7).
- cronly's `claude_session` and `openai_session` are one `agent_session` action (VX10).
- D22, D25, D28, D31 and D34 are folded into D37 (§6); the vendor plans' operation lists are the
  family members.

## 8. Open questions and later

- **D37** (owner/code): the family prices of §6. Nothing billable ships before it.
- The vendor registrations (D23, D26, D29, D32, D35) and L11 stay open as they were.
- Spikes that decide adapter shape, each already flagged in its plan: mTLS client certificates on
  Workers (OA §6.3), a FIC on a multi-tenant Entra app across tenants (MS §6.1), FCM with federated
  tokens (GO §15.4), whether a single-tenant bot serves other tenants (MS §11.2).
- Later: a sixth vendor as the test of §1 (GitLab trust policies and webhooks, or Slack beyond
  subetha's transport); Bedrock as a fourth `claude` route; GHES and sovereign clouds as second
  instances in VX1.

## 9. Progress

- **2026-11-29, wave 0 in DBA.** VX1 registry (`src/providers/registry.js` and one descriptor per
  vendor; flags with `PROVIDER_FLAGS` overrides, public at `GET /api/v1/providers`). VX2 workload
  issuer (`src/services/workload-issuer.js`), links (`src/durable-objects/account/links.js`,
  `src/api/links.js`) and adapters (`src/providers/links/`: Google, Microsoft/Azure, Anthropic and
  OpenAI behind `anthropic_wif`/`openai_wif`). VX5 trust policies
  (`src/durable-objects/account/trust-policies.js`, `src/api/workload.js`, adapters in
  `src/providers/trust/`: `github`, `google`; registry index `wtp:` → account). VX4(c)
  `packages/verify/src/standard-webhooks.js` with vectors; `packages/verify/src/jwt.js` for
  RS256/ES256 tokens of outside issuers. VX14 `test-utils/fakes/` (OIDC issuer, STS). Routes in
  `src/api/vendor-routes.js`, spread into `API_ROUTES`. Proposed D37 prices `trust_change`,
  `link_token`, `workload_exchange` (`src/utils/pricing.js`), refused in production until
  `d37_prices` is on.
- **Decisions made while building** (change them here if they turn out wrong): the exchange
  request names its policy (`policy: "wtp_…"`) so one account's policies never make another's
  ambiguous; link verification and probes are free (bounded operator costs); vendor access tokens
  are cached only in the account object's memory; Google `workspace` (delegation) links are not offered yet (the
  exchange's bearer form came later the same day); the link monthly cap is left to the broker (VX10).
- **2026-11-29, later.** Python and Go ports of the Standard Webhooks verifier. VX6 first part:
  `src/auth/known-clients.js`, `src/auth/cimd.js`, loopback redirects on any port, discovery
  additions, consent page for CIMD and known clients.
- **2026-11-29, later.** `dba workload token --policy wtp_…` (`packages/cli/workload.js`,
  `commands/workload.js`): GitHub Actions, Google metadata server or `DBA_SUBJECT_TOKEN` sources;
  the key stays in the job. The `setup-dba` Action wraps it in the separate repository (see below).
- **2026-11-29, siblings.** subetha `eca3481`: VX4(b) ingest framework (`workers/api/src/ingest.ts`;
  `/v1/ingest-sources`, `/v1/ingest/<provider>/<id>`; Standard Webhooks for `standard`,
  `anthropic`, `openai` using the vendored `standard-webhooks.js`, GitHub HMAC; thin events on the
  owner's topic, once per delivery id; Event Grid and Pub/Sub verifiers still to add) and VX11
  `webhook` mode as a `format` on webhook endpoints (`teams`, `google_chat`; URL host checked,
  never shown, mentions and links neutralised; priced as a webhook, not a new `chat_delivery`).
  cronly `3b7e521`: GitHub-verified triggers; the secret is derived from the trigger's identity
  rather than being a job secret (customer secrets are decrypted only in the executor), and the
  summary is flat `input.github_*` because templates are one level deep. VX8: each site annotates
  its tools and publishes a `dba-tools/1` catalog (cronly `3f3db6a`, hashbin `ad0f370`, subetha
  `8b9aa97`); DBA vendors them in `spec/tools/` (`scripts/sync-tool-catalogs.mjs`) and generates
  its own (`src/services/tool-catalog.js`).
- **2026-11-29, connector records (VX6).** `src/services/connectors.js`,
  `src/durable-objects/account/connectors.js`, spec §6d, `src/connectors.test.js`. `/oauth/authorize`
  takes a first-party site's MCP URL as `resource` (scope: that site's actions, default its service
  reads); the record is a service credential (`purpose: "connector"`) per client, so Revoke and the
  status list work as for any credential; refresh tokens are per site, rotate (stable for ChatGPT)
  and revoke the record on reuse. `@devicebasedauth/verify` takes them with
  `acceptConnectorTokens: true`. Decisions: `aud` is the site name (what the verifier and grants
  already use), not the MCP URL; every consent is charged `issue` and every refresh `token` (no new
  price); a record lasts a year from its latest consent; DBA's own `/mcp` stays an API-key style
  connection. Not yet: the consent screen offering the other sites at once, the Python and Go
  verifiers, confidential clients, inbound assertions.
- **2026-11-29, connector pass (AN2).** hashbin `e91726f`, cronly `c51c98e`, subetha `5a12e34`
  vendor verify at `f49baad`, accept connector tokens on `/mcp` only (refused elsewhere), map
  grants as for DBA access tokens with the account link and spend caps, never open a session or
  write a device row, and serve RFC 9728 metadata naming DBA (hashbin keeps its own server second;
  subetha drops Clerk; cronly's is new). subetha also caps each connector per day with its
  `oauth_daily_cap_micros`. DBA's default grant now adds `cronly:read` and `subetha:subscribe`, so a
  client that asks for nothing can use the tools. Open: cronly jobs saved through a connector stop
  when its tokens stop (the job binding follows the credential's expiry); subetha's topic tools
  need a `topics` action DBA's catalog lacks; staging subetha (`staging.subetha.us/mcp`) is not a
  DBA connector resource; cronly's production deploy is off (`CRONLY_DEPLOY_ENABLED`); no live
  round trip with a real client yet.
- **2026-11-29, connector tokens in the ports.** Six connector vectors in
  `spec/vectors/credentials.json` (valid; refused as `any`, with two audiences, without `svc` or
  `client_id`, an access token presented as one); the Python and Go verifiers pass them and take
  connector tokens only when asked (`accept_connector_tokens=True`, `AcceptConnectorTokens`).
- **2026-11-29, one consent for many sites (VX6).** The connector consent screen offers the other
  sites (ticked by default, read-only defaults, `also` in `POST /oauth/authorize`); a later
  authorization for a ticked site posts `only_if_granted: true` first and returns at once when the
  client's live record already grants what it asks (spec §6d, `src/connectors.test.js`,
  `frontend/tests/authorize.spec.js`). Decisions: the silent path needs no recent sign-in because it
  grants nothing new, and it never narrows the record (a client asking for less keeps what the
  owner allowed); the other sites get only their defaults, never writes.
- **2026-11-29, fake MCP client (VX14).** `test-utils/fakes/mcp-client.js` drives any
  known-client profile (CIMD or dynamic registration, loopback on a new port, PKCE, RFC 9207 `iss`,
  rotating or stable refresh); `src/fake-clients.test.js` runs every `KNOWN_CLIENTS` row against
  every connector site: one consent, the other sites without a screen, offline verification at each
  site and refusal at the others, refresh, and a replayed refresh token. Not yet: running the same
  driver against the sibling sites in the J9 local stack (needs them running).
- **2026-11-29, bearer form (VX5).** A policy with `bearer_allowed: true` gets one service record
  (`purpose: "workload-bearer"`, a status bit, listed under Credentials); an exchange asking for
  `…:token-type:access_token` with an `audience` gets a `dba-access+jwt` for that audience, ≤ 300 s,
  carrying the record's cid and the `wl` claim (spec §6c). Deleting the policy revokes the record.
  Decisions: no record per bearer token (they are five-minute tokens; the policy's bit revokes them
  all); the record lasts a year and is extended when used within its last 30 days; same
  `workload_exchange` price. `dba workload token --bearer [--audience SITE]` prints one.
- **2026-11-29, `setup-dba` (VX5, GH3).** Public repository
  [curtcox/dba-actions](https://github.com/curtcox/dba-actions) (`aead15b`), not
  `devicebasedauth/actions`: there is no `devicebasedauth` GitHub organization yet, and a
  transferred repository keeps redirecting. A composite Action: it installs `dba` from a pinned
  commit of this repository (sparse `packages/cli` + `packages/verify`, until the CLI is on npm),
  keeps the profile in `$RUNNER_TEMP` with `DBA_AUTO_RENEW=0`, runs `dba workload token` (or
  `--bearer`, masked `token` output) and writes a job summary with the cost. Its CI runs
  shellcheck, a stub-`dba` test of the exchange script and a real install. Not yet: a live run
  against production with a real policy; Marketplace listing and release tags (VX15); bumping
  `dba-ref` when the CLI changes.
- **2026-11-29, confidential clients (VX6).** `POST /oauth/register` takes
  `token_endpoint_auth_method` `client_secret_post` or `client_secret_basic` and returns a
  `client_secret` once (`src/auth/client-secrets.js`, `src/client-secrets.test.js`); the token
  endpoint requires it (body or Basic) for both grants and for connector consents, and discovery
  lists both methods. Decisions: registration stays stateless (the signed client_id carries the
  method and the secret's SHA-256), so rotating a secret means registering again (a new client_id,
  connector record and consent); either method is accepted whichever was registered; PKCE is still
  required; a secret presented by a public client is ignored, not refused, so no existing sign-in
  client can break. Not yet: a Clients page for hand-registered clients (Copilot Studio, Teams
  developer portal) — today an admin registers with one `curl`. Inbound assertions wait on VX7
  linked identities (wave 1), since they may only map to an existing one.
- **2026-11-29, wave-0 proof, DBA part.** `docs/samples/workload.mjs`, run by
  `npm run test:samples` (so in CI): a GitHub trust policy, `dba workload token` in a job given a
  runner's environment, and a Google and an Azure link that each go live only after the probe
  subject is refused, then hand out a token. The harness's fake vendors
  (`scripts/sample-vendors.mjs`, from `test-utils/fakes/`) are reached through
  `LOCAL_VENDOR_ORIGIN` (`src/utils/vendor-fetch.js`, read only when `ENVIRONMENT` is `local`).
  Still to prove: publishing to hashbin, scheduling a cronly check and notifying through subetha
  from that job, and the fake Claude/ChatGPT clients against the four running sites — all need
  the J9 four-site local stack (B11); in-process, the client part is `src/fake-clients.test.js`.
- **2026-11-29, org requirements (VX7, wave 1).** `require.github`, `require.entra`,
  `require.google`, `require.claude_org`, `require.openai_org` with one evaluator
  (`packages/verify/src/org-requirements.js`, `grants_org.go`, `org_requirements.py`; spec
  evaluation.md §3.6a, credential.md §9 `orgs`). Online they read `context.memberships`; offline the
  grant is online-only unless a current confirmation says `orgs: true`. Decisions: the cases live
  in `scripts/vectors/org-cases.mjs` but are written into `evaluation.json` (so every port's
  existing vector runner checks them) rather than a separate `org-requirements.json`; GitHub teams
  are matched by numeric `team_id`, not the `team_slug` GH §11.2 named (slugs change on rename);
  the only GitHub role is `admin` (every member already satisfies a requirement without a role);
  an organisation requirement needs an organisation record, a team record alone does not count.
  DBA has no memberships yet, so such grants are issued but never allow, and no confirmation
  carries `orgs`.
- **2026-11-29, linked identities (VX7).** `src/services/identities.js`,
  `src/durable-objects/account/identities.js`, `src/api/identities.js`, `src/identities.test.js`:
  records `{ provider, instance, subject, display, kind, linked_at }` for the VX1 provider ids
  (github, microsoft, google, anthropic, openai), a registry index `idn:` keeping one identity on
  one account (another account gets 409 `identity_linked_elsewhere`), `GET /api/v1/identities`
  (`identity:read`, so `dba:identity:read` for siblings), `DELETE …/:id` (`identity:write`, recent
  sign-in), a security notice on link and unlink, and `identities` in the joined view. Linking is
  reached only from vendor sign-in adapters (wave 2) and, locally, `POST /api/v1/dev/identities`.
  Decisions: the scope is `identity:read` (singular, as the plan's `dba:identity:read`); the same
  login under another GitHub instance is another identity; the display is refreshed on relink by
  the same account. Also: `frontend/openapi.json` shares its success responses as components
  (`OK`, `Billed`), 254 → 204 KiB. Not yet: `sub_<vendor>` claims (`require.subject`).
- **2026-11-29, membership cache (VX7).** `src/durable-objects/account/memberships.js`,
  `recordMembership` in `src/services/identities.js`, `src/memberships.test.js`: records
  `mbr:<provider>|<org>|<group>|<role>` per account, each tied to a linked identity of the matching
  vendor and live until `expires_at` (adapter-chosen, 60 s–30 days, default a day); `/authorize`
  reads them in one call only for credentials with organisation requirements (`decision` now
  counts 5 DO requests worst case); a confirmation says `orgs: true` only when every requirement
  of the credential holds at signing; `GET /api/v1/memberships` (`identity:read`); locally
  `POST /api/v1/dev/memberships`. **Offboarding**: a membership turning false, or the identity
  being unlinked, revokes every credential that has organisation requirements, no longer meets them
  and may hold an `orgs: true` confirmation (`confirmed_orgs`), with a security notice; online-only
  uses need nothing since every decision reads the cache. Decisions: revoke rather than un-confirm
  (an un-confirm leaves the signed confirmation valid offline until `exp`); a record merely
  expiring does not offboard (an adapter that stops reporting is not proof of departure; the
  confirmation's `every_s` bounds that window); the per-account "un-confirm instead" policy and
  notifying a subetha topic wait until there is a topic to notify. Not yet: the adapters that feed
  it (wave 2, each vendor's registration).
- **Next (VX7)**: the `group` gate, designed in [group_gate.md](group_gate.md) (rosters,
  cross-account invites, n-of-m with veto; G1–G6); the SSF receiver; `require.subject` claims.
- **Next (other)**: a live round trip with Claude; a live `setup-dba` run; the sibling half of the
  wave-0 proof once J9 exists.
