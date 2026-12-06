# Vendor integrations: shared foundations and combined order (plan)

Status: **built through wave 3 in code, mostly behind flags; waiting on vendor registrations and
live checks** (STATUS B17; decision D36, prices D37). What is built and what is left, per item:
§9. Written to be picked up cold. It combines the five vendor plans into one programme:
[github_integration.md](github_integration.md) (B12, GH1–GH9),
[anthropic_integration.md](anthropic_integration.md) (B13, AN1–AN12),
[openai_integration.md](openai_integration.md) (B14, OA1–OA12),
[microsoft_integration.md](microsoft_integration.md) (B15, MS1–MS14) and
[google_integration.md](google_integration.md) (B16, GO1–GO15). Like them it spans DBA, `hashbin.org`, `cronly`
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
parts remain. Where the code lives is in §9.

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
- **Monthly cap**: `monthly_cap_microdollars` counts DBA token and broker fees together in each
  UTC month (absent/null: unlimited); set vendor usage limits at the vendor separately.
  `PATCH /api/v1/links/<id>` changes the cap without resetting spend (recent sign-in,
  `trust_change`). Cap refusals are free 402 `link_cap_reached`; a healthy capped link shows
  `at_limit` until its cap is raised or the UTC month rolls over.
- **Lifecycle**, one state machine: create → show issuer/audience/subject and vendor setup
  snippets (adapter: Console steps, OpenAI dashboard steps, `az`/Bicep, `gcloud`/Terraform) →
  verify (exchange plus a harmless call; adapter supplies the call and a retry window, 15 minutes
  for Entra's `AADSTS70021`) → **negative probe** (adapter policy: weekly for Anthropic, OpenAI and
  Google; at creation only for Entra's exact matching) → live → `<vendor>.link_failed` /
  `.link_limited` J7 events → delete.
- **Lifecycle notices**: choose DBA as a source under Site events; selected failures and DBA cap
  or vendor 429 limit transitions prepay `provider_event` (17 µ$, D37) separately from the
  token/broker cap. A bounded signed outbox uses the consent's exact Subetha topic and budget;
  stopping or replacing consent drops pending work. See [spec/site-events.md](../spec/site-events.md).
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

Built once from GH1/MS1/GO1 (all three adapters exist, ahead of their registrations):

- **`ProviderDO`**, one class keyed per installation (GitHub host+installation, Microsoft tenant,
  Google account or domain) or per Google workspace link, with: install/consent records (admin consent per tenant, granted scopes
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
- **Plugin source** with four builds, all hook-free: Claude (gateway only),
  ChatGPT/Codex (gateway only), Microsoft 365 app package (declarative agent, `agent_skills`),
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
- **Enhance** skill and `dba enhance-check` with one porting table whose rows come from the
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
| **1** | D37 family prices (settled 2026-12-01) | Everything billable below | owner |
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

Waves 0, 1 and 3 are built; wave 2 is built in code but waits on the registrations and live checks
(§9). **Wave-0 proof**, run in CI by `docs/samples/workload.mjs` (links) and
`docs/samples/joined-vendors.mjs` (`npm run test:joined`, the real four-site stack): a GitHub
Actions workflow with no stored secret publishes to hashbin, schedules a cronly check and notifies
through subetha into Teams Workflows and Google Chat; every known-client profile connects to all
four sites with one consent and through the gateway, refreshes and is refused on replay; a Google
link and an Azure link each return a verified token and refuse the probe subject.

Record progress in §9 and STATUS B17 for VX items, and in B12–B16 for vendor phases; a commit that
finishes a VX item that delivers a vendor phase updates both rows.

## 6. Prices by operation family (D37)

Each family has one price, set from the costliest member's worst case and checked by the floor rule
(`price × 0.92 ≥ 1.5 × worst-case cost`) for every member. `OPERATIONS` keeps one entry per member
(the counts differ), all pointing at the family price; `src/cost-counts.test.js` checks each.

| Family | Members (from the vendor plans) |
|--------|----------------------------------|
| `provider_token` | `github_token`, `graph_token`, `google_token` |
| `provider_proxy` (per call; per started MiB above the cap; `$batch` per sub-request) | `github_proxy`, `graph_proxy`, `google_proxy` |
| `provider_event` (per routed delivery; lifecycle notices 17 µ$) | link failure/limit notices (Anthropic, OpenAI, Microsoft, Google); later `github_event`, `graph_event`, `google_event` |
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
| operator costs (bounded, monitored) | unrouted GitHub webhooks, secret scanning, RISC events, link probes and verification |

Families added while building, each at its floor price: `provider_proxy_mib`,
`provider_watch_event` (a delivery a watch reads or catches up), `directory_sync` +
`directory_fact` (VX7 G6), `provenance_sign` (VX12), `operator_tokens` and `operator_media`
(VX10 `balance`), `moderation` (OA8). Amounts are in `src/utils/pricing.js` and
[docs/business/pricing.md](../docs/business/pricing.md).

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

- The vendor registrations (D23 GitHub App, D26 Anthropic, D29 OpenAI, D32 Entra app, D35 Google
  project and client) and L11 (Terms/Privacy) are open; almost everything left in §9 waits on one
  of them.
- Spikes that decide adapter shape, each flagged in its plan: mTLS client certificates on Workers
  (OA §6.3), a FIC on a multi-tenant Entra app across tenants (MS §6.1), FCM with federated tokens
  (GO §15.4), whether a single-tenant bot serves other tenants (MS §11.2).
- Later: a sixth vendor as the test of §1 (GitLab trust policies and webhooks, or Slack beyond
  subetha's transport); Bedrock as a fourth `claude` route; GHES and sovereign clouds as second
  instances in VX1.

## 9. Where it stands

Everything below passes against the fakes in `test-utils/fakes/`; **no vendor's half has been
exercised live** unless it says so. The owner's live checks are in
[docs/ops/live-checks.md](../docs/ops/live-checks.md); record their outcomes here. Flags are in
`src/providers/registry.js` (`GET /api/v1/providers`); "local" means on in `dev:local` only.
Routes are declared in `src/api/vendor-routes.js`.

**Production ops still open:** set `DBA_WORKLOAD_KEYS` (without it the workload and link routes
answer 503); add `ProviderDO` and `RosterDO` to `COST_SAFETY_DO_NAMESPACES`; hashbin's
`STEPS_KEYS_SECRET` and subetha's `TRANSFORM_KEYS_SECRET`.

| ID | Built | Left |
|----|-------|------|
| VX1 | `src/providers/registry.js` + one descriptor per vendor; the flag table (on in production: `d37_prices`, `group_gates`). | — |
| VX2 | Workload issuer (`/workload/jwks.json`, `src/services/workload-issuer.js`); links (`/api/v1/links`, `src/providers/links/`) for Google (including `workspace` delegation links), Azure (including `graph`), Anthropic (`anthropic_wif`) and OpenAI (`openai_wif`); verify + negative probe (free); `POST /links/:id/token`; monthly DBA fee caps (402 `link_cap_reached`); eight lifecycle event types delivered through subetha (`provider_event`); dashboard Provider links page. | Live checks of each link kind; the OpenAI adapter needs D29's issuer enablement. |
| VX3 | `src/providers/platform/` (`core.js`, `access.js`, one adapter per vendor): install/consent, sealed token store (with Google DPoP-bound refresh tokens, per-account ES256 key sealed apart from tokens behind `google_dpop_refresh`), narrowed token handout, proxy with request matchers; GitHub App (`github_app`), Graph (`microsoft_operator_app`), Google Workspace (`google_operator_client`). | Registrations D23/D32/D35, then live checks (including Google DPoP refresh). |
| VX4 | (a) Routes (`/api/v1/<vendor>/routes`): GitHub webhooks; Graph subscriptions (also via Event Grid); Google Calendar/Drive channels, Forms, Chat and Meet via Pub/Sub (`google_pubsub_sources`), Gmail on a workspace link; ⅔-lifetime renewal, item reads and cursor catch-up; destinations webhook, subetha, cronly, hashbin. (b) subetha `/v1/ingest/<provider>` (GitHub, Standard Webhooks, Azure, Google) and DBA OpenAI webhook endpoint registration by API (`/api/v1/openai/webhooks` via an OpenAI link, with write-only SubEtha secret handoff and rollback, behind `openai_wif`, OA §12.1). (c) Standard Webhooks in all three verifiers; MCP Events (OA4) on `/mcp/all`. | Live checks (the Google event-type strings and OpenAI WIF service-account webhook scope are unconfirmed); Drive stays on channels while its Events API is a preview. |
| VX5 | `POST /api/v1/workload/token` and trust policies (`src/providers/trust/`): `github`, `google` (service accounts, SPIFFE Agent Identity, Apps Script behind `google_apps_script_workloads`, local), `entra` (`entra_workloads`, local); bearer form; `wl.*` vectors; `dba workload token`; `setup-dba` and `hashbin-publish` in curtcox/dba-actions; `packages/apps-script/` `DBA.fetch`. | Live `setup-dba` run; live Apps Script run and a published library id; Entra live check. |
| VX6 | Known clients (`src/auth/known-clients.js`), CIMD, DCR (public and confidential), Registered clients page with product presets, connector records (one consent, many sites), private_key_jwt from CIMD clients, step-up scope challenges, inbound assertions (Entra SSO, Google add-on, Claude ID-JAG, EMA setup `PUT /api/v1/ema/issuer`), `cnf.ca` binding (`chatgpt_mtls` + `CHATGPT_MTLS_CA`). | Live round trips with Claude (EMA, gateway) and the registered-client products; the Workers mTLS spike before `chatgpt_mtls` goes on. |
| VX7 | `require.<vendor>` org requirements and `require.chatgpt_workspace` in all three verifiers; identities (`/api/v1/identities`, joined view, `sub_<vendor>`); vendor sign-in for GitHub, Microsoft, Google, Claude (`anthropic_signin`) and ChatGPT (`openai_signin`) behind their flags, with Link buttons on the Account page; membership cache with offboarding; `group` gate ([group_gate.md](group_gate.md), on); G6 roster sync for GitHub (webhooks + daily reconcile, `github_directory`), Google Directory (`google_directory`) and Entra (`entra_directory`), all local, with a dashboard panel for Google and Entra and a dashboard GitHub page (installations, team sync); SSF receiver `POST /api/v1/ssf/<provider>` (Google RISC, off until `GOOGLE_RISC_AUDIENCES`). | Registrations D26/D29 for Claude/ChatGPT sign-ins; registering the RISC stream (needs GO1); live checks (Directory `id` = Google `sub` is assumed). |
| VX8 | `dba-tools/1` catalogs (with optional `ui_resource` and `invoking`/`invoked` strings); gateway `/mcp/all` (`gateway_call`) with `explain_setup`, `joined_balances`, `quote_plan` (dry runs over MCP by the J8 `_meta` convention, sent only to catalog tools marked `dry_run`: hashbin, subetha `publish`, cronly `run_job`/`prose_to_cron`) and MCP tasks (`params.task`, `tasks/get`, `tasks/result`, `tasks/list`, `tasks/cancel`); MCP Apps read-only UI resources (`ui://devicebasedauth.org/balance-card`, `quote-card`, `approval-status` on `ui.devicebasedauth.org`, zero-network CSP, approvals stay on devicebasedauth.org) via `resources/list` and `resources/read` on `/mcp` and `/mcp/all`; `_meta["mcp/www_authenticate"]` on step-up challenges and site 403 tool errors; four hook-free plugin builds from `packages/plugin/` (six skills), validated offline and by `test:plugin-hosts`; `npm run package:plugins` review ZIPs, `.mcpb` and the review kit; `scripts/publish-skills.mjs`; Power Platform connectors; Looker Studio connector (`packages/looker-studio/`). | Other site steps beyond hashbin, subetha `publish`, cronly `run_job`/`prose_to_cron` are reported unquoted; sibling-site MCP App cards (cronly timeline, hashbin preview); authenticated Microsoft package rules and its OAuth registration; live host checks; listings (registrations). |
| VX9 | Agent keys `dbag_` (dashboard; `POST /api/v1/agent-keys/exchange` for one site's `/mcp`; monthly caps); `GET /api/v1/gateway/policy` for five hosts; recipes in `frontend/docs/agents.html`; `dba claude vault add`; `dba mcp` stdio bridge; `dba agent-key` (list, create with gate re-verification, renew, revoke). | Live runs of the vault command and of an agent key in Codex cloud. |
| VX10 | Broker (`src/services/broker.js`): Claude (Messages, Message Batches `/claude/batches`, Files API `/claude/files*`), OpenAI (Responses, background, Batches `/openai/batches`, Audio Transcriptions `/openai/audio/transcriptions`, Vector Stores `/openai/vector_stores*`, Realtime secrets), Gemini; `linked` payer (Anthropic Linked billing via WIF-authenticated PAR + PKCE, sealed refresh token, daily + pre-call health checks, `require_zdr` guard, behind `anthropic_linked_billing`); `link` payer on Anthropic, OpenAI, Google → Vertex, Azure → Foundry links; grant limits (`spend_usd_per_month`, `max_output_tokens`, `payers`, `links`, `tools`); spend rows and usage reads (`/claude/usage`, `/azure/usage`, local `dba openai usage`); Managed Agents sessions; `balance` payer for all three families with media and OpenAI moderation (`operator_payers`, off); `POST /api/v1/openai/moderations`. Site features: cronly `ai` and `agent_session`, subetha transforms, `ask` and moderation, hashbin publish steps and dispute triage. | Linked billing live after D26; operator payers live after D26/D29/D35; OpenAI agent sessions after the Agents API re-check; subetha `route` transforms (fan-out billing undesigned); live link runs. |
| VX11 | cronly `github`/`microsoft`/`google` actions on one operation table; subetha `webhook` mode and `as_me` endpoints (Teams, Google Chat, GitHub comments, Outlook, Gmail); Google Chat app slash commands (`/hashbin`, `/cronly`, `/subetha`) in `/workspace-addon/*`. | subetha `app` mode outbound delivery (Teams bot/feed, Google Chat app); live runs. |
| VX12 | `spec/provenance.md` + vectors; `POST /api/v1/provenance`; `POST /api/v1/<github\|microsoft\|google>/import` (fixed versions, Excel as CSV) with `proxy`-asserted statements; hashbin import sources, sync, publish back, living documents and the provenance card; `enhance-for-hashbin` skill and `dba enhance-check`. | Live runs, including `hashbin-publish` in a workflow. |
| VX13 | Shared origins in the frame (and approval-page GitHub Pages owner + linked "your own GitHub Pages" display, GH5 §9.4); Web Bot Auth verifier + vectors; sensitive actions refused to agent browsers on all four sites (`agent_not_allowed`), audit `via`, the $50/day agent deposit cap. | Live check with real agent browsers. |
| VX14 | Fakes (OIDC issuer, STS, OAuth, MCP client, GitHub, Graph, Google); vectors per abstraction; joined-stack proof in CI; live-check runbook. | — |
| VX15 | D37 settled (§6). | Registrations D23/D26/D29/D32/D35; L11 Terms/Privacy pass. |

Vendor-only surfaces (§3) are tracked in their vendor plans and STATUS rows B12–B16.
