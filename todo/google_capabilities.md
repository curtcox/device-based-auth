# Google capabilities considered — companion to the Google plan

Part of [google_integration.md](google_integration.md) (STATUS B16), split out to keep each file
under the prose size limit. It is that plan's §4: every Google capability weighed, what the plan
does with it and in which phase. "§" references point into the plan; "Phase" points at its §18.
"MS"/"AN"/"OA"/"GH" = shared with B15/B13/B14/B12. Facts checked 2026-11-29 against
developers.google.com, docs.cloud.google.com (cloud.google.com docs now redirect there),
aistudio.google.com/docs (ai.google.dev's Gemini API docs now redirect there), antigravity.google,
knowledge.workspace.google.com and the Workspace Updates blog. β = preview; **unverified** = not
confirmed from an official page. Google renamed and retired a great deal in 2025–2026 (§4.10).

### 4.1 Identity, OAuth and Workload Identity Federation

| Capability | Use | Phase |
|------------|-----|-------|
| Scope tiers: non-sensitive (`drive.file`, `gmail.labels`, `chat.bot`), **sensitive** (`gmail.send`, `spreadsheets`, `documents`, `chat.messages.create`, `chat.spaces`; Calendar, Tasks, Forms, People **unverified**, believed sensitive; review up to ~10 days with a demo video and per-scope justification), **restricted** (Gmail read/modify/metadata/compose, `drive`, `drive.readonly`, `drive.metadata`, `chat.messages`; plus a yearly **CASA** assessment, AL1/AL2, Letter of Validation, assessor fees) | Operator client: non-sensitive and sensitive only (D33) | GO1 |
| Brand verification (Search Console domains, homepage and privacy policy on the domain; automated, minutes); unverified apps capped at 100 new users for the project's lifetime; "Testing" tokens expire after 7 days | GO1 ships only after verification (D35) | GO1 |
| **Granular consent** always on (domain-wide delegation and admin-trusted apps exempt; HTTP add-ons required it from 2025-12-01) | DBA records the scopes granted and refuses grants that need a missing one | GO1 |
| Refresh tokens end after 6 months unused, on password change (Gmail scopes), beyond 100 per account per client, or on an org admin's re-auth policy; `oauth2.googleapis.com/revoke` removes the grant for every client in the project | Encrypted in `GoogleDO`; "needs attention" on `invalid_grant`; revoke only when no grant needs it | GO1 |
| **DPoP for Google refresh tokens** (announced 2026-10-15; ES256; access tokens stay bearer; no RFC 8693 at the consumer endpoint) | DBA binds every stored Google refresh token (§6.3) | GO1 |
| Web OAuth clients authenticate with a client secret | One Worker secret, rotated (§6.1) | GO1 |
| **Workload Identity Federation**, custom OIDC issuer: RS256 or ES256; `exp − iat` ≤ 24 h; `aud` = the provider resource name (or allowed audiences); JWKS by discovery or upload (≤ 8 keys); `google.subject` ≤ 127 bytes; CEL attribute conditions; direct access `principal://…/subject/<sub>` or impersonation; STS 6,000/min per project | Google links and the operator's own access (§7) | GO2 |
| **Domain-wide delegation**: super admin adds client id + scopes; reaches **every user** (not scopable to OUs); may need a second super admin (multi-party approval); up to 24 h to apply; RS256 JWT ≤ 1 h; Google advises `signJwt` (needs `roles/iam.serviceAccountTokenCreator`) over keys | App-only Workspace on a link, incl. Gmail watch (§7.3) | GO2 |
| **Cross-Account Protection (RISC)**: SETs for sessions/tokens revoked, account disabled/enabled, credential change required; receiver on an authorized domain, stream API `v1beta`, security use only; **no events for Workspace users** | Shared SSF receiver for personal accounts (§13.3) | GO3 |
| Workspace SSF **receiver** β (accepts CAEP session-revoked from IdPs) | Later: DBA as a Workspace IdP transmitting to it (§21) | later |
| Sign in with Google: `sub` stable and never reused; `hd` for Workspace (absent for consumers; check server-side); FedCM in Google Identity Services | Identity link (§13.1) | GO3 |
| Directory `members.hasMember` (nested only within one domain; Groups Reader role); Cloud Identity `checkTransitiveMembership` (Enterprise or Cloud Identity Premium only) | `require.google` groups (§13.2) | GO3 |
| Google-signed ID tokens: metadata server (`format=full` adds `google.compute_engine`), Cloud Run (also `X-Serverless-Authorization`), GKE, Pub/Sub push, Apps Script `getIdentityToken()` (`aud` = the script's OAuth client id); **Agent Identity** (SPIFFE principals for Agent Runtime, Gemini Enterprise, Cloud Run, GKE; mTLS-bound Google tokens; can mint OIDC ID tokens for third parties) | `google` trust policies (§14.1); push authentication (§8) | GO10, GO4 |
| Workspace third-party SSO profiles, Context-Aware Access, client-side encryption key services | Later (§21) | later |

### 4.2 Workspace data

| Capability | Use | Phase |
|------------|-----|-------|
| **Google's own Workspace MCP servers** (GA 2026-11-24: Gmail, Drive, Docs, Sheets, Slides, Calendar, Chat, Tasks, People; OAuth clients marked "for an AI-powered agent"; delegation supported; Standard Tier 5,000 requests/day per project per product) | AI clients reach Workspace directly through them; the gateway never duplicates them (§11.4) | — |
| **Workspace API tiers**: Standard (free, default) and Scaled (billing account, per-1K prices) billed from 2027-04-01; from 2027-02-01 AI agents calling REST directly get Standard quotas only | Operator project quotas; Scaled cost in D34 prices | GO1 |
| Gmail `send` (sensitive; ~2,000 messages/day per Workspace user) | cronly actions, subetha `gmail` transport (§9) | GO5 |
| Gmail read and `users.watch` (restricted; topic in the caller's project, publisher `gmail-api-push@system.gserviceaccount.com`; renew within 7 days, daily advised; ≤ 1 notification/s per user, extras dropped; `history.list` catch-up and polling fallback) | Delegated links only; otherwise forwarding to subetha (§8.2) | GO4 |
| Drive `drive.file` + **Google Picker** (web; desktop/mobile Picker opens in the system browser); export ≤ 10 MB (PDF, HTML, `text/markdown` for Docs, xlsx, csv) | hashbin import/publish (§16), cronly actions | GO5, GO12 |
| Calendar (narrow scopes such as `calendar.app.created`, `calendar.events.owned`), Sheets (`values.append`; 300 writes/min per project), Docs, Slides, Tasks, Forms, People | cronly actions (§9) | GO5 |
| Meet REST API (recordings, transcripts, smart notes) | Events (§8) | GO4 |
| Google Photos: Library API limited to app-created items (2025-03-31); **Photos Picker API** | hashbin import of chosen photos (§16) | GO12 |
| YouTube Data API uploads (`youtube.upload`; own quota bucket; unverified projects' uploads no longer forced private since 2026-11-02) | Later cronly action | later |
| NotebookLM Enterprise API β (sources from URLs, Drive, uploads; renamed "Gemini Notebook Enterprise", **unverified**) | Later: add hashbin pages as sources | later |
| Keep API (Workspace, delegation only), Sites, Blogger | Not used | — |

### 4.3 Events

| Capability | Use | Phase |
|------------|-----|-------|
| **Pub/Sub push** to any HTTPS endpoint with a Google-signed OIDC token (custom `aud`, service-account `email`, `email_verified`, ≤ 1 h old); at-least-once | Every Pub/Sub source lands at DBA this way (§8.1) | GO4 |
| **Workspace Events API** v1 (CloudEvents to Pub/Sub only): Chat spaces, messages, memberships, reactions; **Drive files, shared drives (GA 2026-05-18)**, comments and approvals (β); Meet conferences, recordings, transcripts, smart notes. Lifetime 4 h with resource data (24 h with delegation), 7 days without. No Calendar | Drive, Chat and Meet events (§8.1) | GO4 |
| Drive `files.watch` (≤ 1 day) and `changes.watch` (≤ 1 week) channels; Calendar `events.watch` (no documented maximum, "not 100% reliable"); `X-Goog-Channel-Token` ≤ 256 chars; no domain verification needed any more | Calendar, and Drive where the Events API does not reach (§8.1) | GO4 |
| Forms API watches (Pub/Sub; publisher `forms-notifications@system.gserviceaccount.com`; 1 week, `watches.renew`; 20 per project per form per event type; tied to the creating user) | `google.forms.response.created` | GO4 |
| Cloud Billing budget notifications (Pub/Sub; `costAmount`, `budgetAmount`; several a day) — there is **no month-to-date cost API** | Spend row (§17.3) | GO13 |
| Eventarc Advanced (HTTP targets VPC-internal only) and any customer Pub/Sub topic | Through a Pub/Sub push to subetha's ingest (§8.3) | GO4 |

### 4.4 Google Chat

| Capability | Use | Phase |
|------------|-----|-------|
| **Incoming webhooks** (Business or Enterprise Workspace only; 1 request/s per space; admins can disable) | subetha's no-app mode (§10.1) | GO6 |
| Chat apps with **app authentication** (`chat.bot`, non-sensitive, service account) post with cards to spaces they were added to; `chat.app.*` scopes need admin approval; user authentication posts as the user | subetha `app` and `as_me` modes (§10) | GO6 |
| Chat apps usable by Workspace, Workspace Individual **and personal accounts**, but built only by Workspace customers | The operator needs a Workspace account (D35) | GO6 |
| **Chat apps as Workspace add-ons** (GA 2025-07); interaction tokens then come from `service-<project number>@gcp-sa-gsuiteaddons.iam.gserviceaccount.com` | The Chat app lives in the add-on (§10.2) | GO6 |

### 4.5 Gemini clients and agents

| Capability | Use | Phase |
|------------|-----|-------|
| **Antigravity CLI** (`agy`; replaced Gemini CLI for consumer plans 2026-06-18): remote MCP by `serverUrl`, OAuth + PKCE with **CIMD** (`https://antigravity.google/oauth/client-metadata.json`) then DCR, fixed redirect `https://antigravity.google/oauth-callback`, protected-resource metadata; **Antigravity plugins** (successor of Gemini CLI extensions: skills, hooks, `mcp_config.json`) | The fourth build of the shared plugin source (§11.1) | GO7 |
| **Gemini CLI** (still for paid API keys and Code Assist Standard/Enterprise): `httpUrl` MCP, discovery + DCR, loopback `/oauth/callback`; extensions (`gemini-extension.json`, `GEMINI.md`, TOML commands, gallery); headless JSON output; `run-gemini-cli` Action with WIF | A second manifest from the same build; CI recipe (§11.1) | GO7 |
| Gemini Code Assist agent mode (powered by Gemini CLI; Code Assist for GitHub winding down) | Same Gemini CLI manifest | GO7 |
| **Gemini Enterprise**: custom MCP server data stores (Streamable HTTP; manual OAuth client id/secret; redirect `https://vertexaisearch.cloud.google.com/oauth-redirect`; blocked by an org policy until an admin allows it); A2A agent registration β (A2A v0.3 only; OAuth or Google ID tokens); Agent Gallery marketplace via Google Cloud Marketplace | Admin guide with a registered confidential client (§11.2); no Cloud Marketplace listing (Stripe only) | GO7 |
| **Connected Apps Platform** β (2026-10-28, US waitlist): MCP servers in the Gemini app and Search; OAuth 2.1 + PKCE, DCR required, redirects `https://oauth-redirect.googleusercontent.com/r/*` (and sandbox/test), refresh tokens not rotated; developer mode at gemini.google.com/devmode | Register the gateway (§11.3; D35) | GO7 |
| Gemini in Workspace side-panel connectors (MCP-based, partner list only, read-only) | Nothing to build until custom servers are allowed | — |
| **ADK** (`McpToolset` with OAuth via Agent Identity β) and **Agent Runtime** (formerly Agent Engine) agents with Agent Identity | ADK sample; agents use §14.1 | GO7, GO10 |
| **A2A** v1.0 (stable, Linux Foundation; signed Agent Cards, OAuth2/OIDC/mTLS schemes) | Later: an Agent Card for the gateway (§21) | later |
| **AP2** v0.2 (FIDO Alliance; Checkout and Payment mandates, human-not-present payments) and **UCP** (Universal Commerce Protocol, 2026-01-11) | Later (§21) | later |
| **Web Bot Auth** for `Google-Agent` β (RFC 9421; `Signature-Agent: g="https://agent.bot.goog"`; keys in its `/.well-known/http-message-signatures-directory`; not every request signed) | B14's agent-traffic rules recognise it (§15.3) | GO11 |

### 4.6 Workspace surfaces and low-code

| Capability | Use | Phase |
|------------|-----|-------|
| **Workspace add-ons** (one add-on for Gmail, Calendar, Chat, Docs, Drive, Meet, Sheets, Slides; HTTP runtime; Google ID tokens per request with `sub`; `basic_`/`custom_authorization_prompt`; link previews `workspace.linkpreview` and resource creation `workspace.linkcreate`) | One add-on served by DBA (§12.1) | GO8 |
| **Workspace Studio** (formerly Flows; GA 2025-12): custom starters and steps from add-ons (`workflowTrigger`, `workflowAction`; GA 2026-09-21), outbound webhooks | Steps and a starter in the same add-on (§12.2) | GO9 |
| Workspace Marketplace (Public/Private/Unlisted, fixed after publishing; OAuth verification; admin install for a domain, OU or group); listing fee: docs say none, developer terms mention one (**unverified**) | D35 | GO8 |
| **Apps Script** (V8 only since 2026-01-31; `UrlFetchApp`, admin URL allow-lists; libraries; HTML served from shared `*.googleusercontent.com`); Sheets custom functions (no user authorization, 30 s) | A `DBA` library and functions (§12.2) | GO9 |
| AppSheet "Call a webhook" (custom headers) | Webhooks to the sites with a narrow agent key (§12.2) | GO9 |
| **Data Studio** (renamed from Looker Studio 2026-04-16) community connectors with OAuth2 | Connectors for spend, runs and topics (§12.2) | GO9 |

### 4.7 Google Cloud and Agent Platform

| Capability | Use | Phase |
|------------|-----|-------|
| **Gemini Enterprise Agent Platform** (Vertex AI renamed 2026-04-22; host `aiplatform.googleapis.com` and `roles/aiplatform.*` unchanged; "Vertex" below): Gemini models (Gemini 4 family current; older versions auto-route then retire) | Vertex adapter on the broker (§17) | GO13 |
| **Claude on Vertex** (enabled per project by a Marketplace entitlement; `publishers/anthropic/models/<m>:streamRawPredict`, `anthropic_version: "vertex-2023-10-16"`; global endpoint cheapest, regional/multi-region +10 %; free `count-tokens:rawPredict`) | `claude:messages` on a Google link (§17.1) | GO13 |
| Zero data retention on Vertex: disable implicit caching and session resumption; abuse logging up to 30 days unless exempted; Search grounding never zero-retention | Operator project settings (§17.2) | GO13 |
| Model Armor (prompt-injection and jailbreak screening; can fail open) | Later: optional screening of operator-paid calls | later |
| Gemini Developer API (service-account-bound "auth keys" by default; OAuth possible; unpaid tier trains on content; EEA/UK users only on paid; Live API ephemeral tokens β) | Not used server-side; hashbin's browser BYO route stays | — |
| Cloud Storage, BigQuery, Cloud KMS | Later: hashbin mirrors, event exports, B6 issuer CAs in the user's KMS | later |
| Google Cloud Marketplace, Apigee, Cloud Scheduler, reCAPTCHA, Analytics, Firebase App Check | Not used (Stripe only; the sites serve their own APIs; cronly schedules; no covert tracking; DBA attests devices itself) | — |

### 4.8 Android, Chrome and Firebase

| Capability | Use | Phase |
|------------|-----|-------|
| Android Keystore and Key Attestation | Exists (B5); Play Integrity stays declined (D10) | — |
| Android **Credential Manager** (passkeys from Android 9, Sign in with Google, digital credentials, Restore Credentials) | Android sample signs in to DBA with it (§15.3) | GO11 |
| Android developer verification for apps installed outside Play (from 2026 in some countries; **unverified** scope) | Sample apps and SDK distribution (D35) | GO11 |
| **Device Bound Session Credentials** (W3C FPWD 2025-08-21; Chrome 146 on Windows, public 2026-04-09; macOS rollout **unverified**; `Secure-Session-Registration`, refresh challenge; on by default for Workspace accounts) | Bind the sites' own session cookies (§15.1) | GO11 |
| **Digital Credentials API** (Chrome 141+, Safari 26; OpenID4VP and ISO mdoc; issuance in Chrome 155); Google Wallet IDs (free relying-party registration for production) | `digital_credential` gate (§15.2) | GO11 |
| Chrome extensions (Manifest V3, Chrome Web Store) | "Send to hashbin / watch with cronly / notify" (§15.3) | GO11 |
| **Firebase**: custom OIDC providers need Identity Platform (code flow with client secret); FCM HTTP v1 (`firebase.messaging` scope, any Google credential; WIF **unverified** but expected); App Hosting origins | DBA as a Firebase sign-in provider; keyless FCM (§15.4) | GO11 |
| Google Play payments policy | Android apps never sell top-ups in the app | — |

### 4.9 Commerce

Stripe stays the only payment path (D33): Google Pay through Stripe Checkout needs only its payment
method domains registered. Workspace Marketplace (fee to confirm), Chrome Web Store, the Gemini CLI
gallery and the Connected Apps Platform are for discovery; nothing is sold through Google.

### 4.10 Retired or ending (do not build on)

**Jules** (read-only from 2026-11-11, shut down 2026-12-31); Gemini CLI and Code Assist IDE
extensions for consumer plans (2026-06-18; use Antigravity); Code Assist for GitHub; **Firebase
Studio** (no new workspaces 2026-06-22, shut down 2027-03-22); Firebase Dynamic Links
(2025-08-25); Photos Library API for non-app content (2025-03-31); Meet Media API (2027-01-15);
Postmaster Tools API v1; Apps Script Rhino runtime (2026-01-31) and Contacts service; Workspace
Events v1beta for Chat/Meet; AP2 v0.1 Intent/Cart mandates; Container Registry; the global HTTP
batch endpoint. Gemini model versions retire on a published schedule: grants name allow-listed
models and the broker follows Google's auto-routing notices.
