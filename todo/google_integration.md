# Google Workspace, Gemini, Google Cloud, Android and Chrome in composite solutions — plan

STATUS B16; decisions D33 and D35 (prices: D37). It spans DBA, `hashbin.org`, `cronly` and
`subetha`, checked out side by side; each sibling records its part in its own STATUS or PLAN.
Google is, like Microsoft ([microsoft_integration.md](microsoft_integration.md), B15, whose
structure this plan mirrors), both a **data platform** and an **AI client and model host**, and
adds a **device platform** (Android, Chrome). It reuses the pieces of B12–B15 (§5).

**Shared pieces** are designed in [vendor_integrations.md](vendor_integrations.md) (B17, D36),
which wins where the two differ; the §5 table names the combined ID for each shared row. The
owner's live checks are in [docs/ops/live-checks.md](../docs/ops/live-checks.md).

Google product facts were last checked on 2026-11-29 (developers.google.com,
docs.cloud.google.com, aistudio.google.com/docs, antigravity.google, the Workspace Updates blog).
β marks preview; **unverified** marks facts no official page confirmed. Google renamed a lot in
2026: Vertex AI is now **Gemini Enterprise Agent Platform** (API host and roles unchanged;
"Vertex" here), Agent Engine is **Agent Runtime**, Gemini CLI gave way to **Antigravity CLI** for
consumer plans, Looker Studio is **Data Studio**. Re-check a fact before relying on it.

## 1. Goal

Someone with a Google account — a personal Gmail account or a Google Workspace account — should be
able to build one solution out of Google's products and the four sites without pasting long-lived
secrets anywhere, with one consent per solution (plus their Workspace admin's where Google
requires it), one place to see and revoke everything, and spend bounded by DBA grants. Typical
solutions:

1. **Gemini and Google's agents use the sites.** Antigravity, Gemini CLI, Code Assist, the Gemini
   app, Gemini Enterprise or an ADK agent on Agent Runtime publishes to hashbin, schedules with
   cronly, notifies through subetha and reads DBA balances.
2. **The sites act on Google.** A cronly job sends Gmail, adds a Calendar event, appends a Sheets
   row, creates a Task or a Doc; subetha delivers a topic to a Google Chat space or a Gmail
   mailbox; hashbin imports from and publishes back to Drive.
3. **Google events trigger work.** A changed Drive file, a Calendar change, a Chat message, a Form
   response, a Meet transcript, mail (where allowed, §8.2) or any Pub/Sub message becomes a signed
   site event that subetha delivers and cronly reacts to.
4. **Google identity counts.** A Google account links to a DBA account; grants and gates may require
   a Workspace domain or group; Google's security signals and leaving the organization revoke what
   depended on them.
5. **Google Cloud workloads and agents use the sites without secrets** (Cloud Run, GKE, Compute
   Engine, Agent Runtime, Apps Script), and the sites reach the user's project and Workspace
   without holding a secret.
6. **Sites call Gemini, and Claude on Vertex**, billed to the user's own Google Cloud project or,
   where the grant allows, to their µ$ balance.
7. **Workspace, low-code and devices get the sites built in**: a Workspace add-on with a Chat app
   and Workspace Studio steps, Apps Script, AppSheet and Data Studio, Android apps, Chrome sessions
   bound to the device, and official IDs in Google Wallet as a gate.
8. **Docs, Sheets, Slides, AI Studio apps and Gemini Canvas pages get more capabilities**: published
   on hashbin with provenance, kept alive by cronly, enhanced and republished.

## 2. Owner decisions (D33)

| Question | Choice |
|----------|--------|
| Who holds Google data access | **Both routes**, as D30. (a) One operator-owned Google OAuth client run by DBA: users consent incrementally, DBA alone holds refresh tokens and mints or proxies under ordinary DBA grants; no sibling holds a Google secret. (b) **Google links**: the user's own Google Cloud project trusts DBA's workload issuer by Workload Identity Federation, so DBA gets project tokens with no key anywhere; a Workspace admin may add **domain-wide delegation** to that project's service account for app-only Workspace access. |
| Restricted scopes | **Avoided in the operator client**: no Gmail read/modify and no full-Drive scopes, so no yearly CASA assessment. Drive access is per file through the Google Picker (`drive.file`); Gmail reading and watching only on route (b) or by forwarding mail to subetha. Revisit if customers ask (§21). |
| Surfaces | **All four phased now**: Gemini clients (Antigravity and Gemini CLI, Code Assist, the Gemini app, Gemini Enterprise, ADK/Agent Runtime; Jules was chosen too but shuts down 2026-12-31, so it is dropped); a Workspace add-on with a Chat app; low-code (Apps Script, AppSheet, Data Studio, Sheets functions, Workspace Studio); Android and Chrome (Credential Manager, Device Bound Session Credentials, an extension, Digital Credentials). |
| Models | **A Vertex adapter on the shared broker** (Gemini, and Claude on Vertex) billed to the user's project through a Google link, **plus operator-paid Gemini** charged in µ$ only where the user's grant allows — the B13/B14 shape. The operator's own Google Cloud access is keyless (§6.1). |
| Money (default, as D21/D30) | **Stripe only**; Google Pay through Stripe Checkout; discovery listings (Workspace Marketplace, Chrome Web Store, Gemini CLI gallery, Connected Apps). Android apps never sell top-ups in the app. |
| Identity (default, as D21/D24/D27/D30) | **A linked identity on the DBA hub.** Clerk's Google sign-in stays a sign-in method, not a link. |

## 3. Where it stands

Built pieces have not run against real Google services. Flags: `google_operator_client` (GO1 and
everything on it; needs verification, D35), `google_dpop_refresh` (GO1 DPoP-bound refresh tokens;
local), `google_digital_credentials` (GO11 `digital_credential` gate; local, needs `DIGITAL_CREDENTIAL_TRUST_ROOTS` and D35), `google_workspace_addon` (GO8/GO9 HTTP-runtime add-on, link previews and Workspace Studio steps; local, needs D35), `google_pubsub_sources` (Forms, Chat and Meet sources;
needs D35 and the operator topic), `google_directory` (Directory sync on GO2 workspace links),
`google_apps_script_workloads` (GO9), `google_workspace_scaled_tier` (from 2027-04-01). The RISC
receiver is off until `GOOGLE_RISC_AUDIENCES` is set. Google links (GO2) need no registration.

| ID | State | Left |
|----|-------|------|
| GO1 | Built: operator OAuth client adapter on the shared `ProviderDO`, `googleapis.com` audience, `workspace`/`personal` accounts, DPoP-bound refresh tokens (ES256, per-account key sealed apart from tokens behind `google_dpop_refresh`, §6.3), `POST /api/v1/google/token`, grant-enforcing `/api/v1/google/proxy/*path` (Gmail send, Calendar, Drive incl. uploads to granted files and folders, Sheets, Docs, Slides, Tasks, Forms, Chat, Photos Picker), `test-utils/fakes/google.js` | Verification (D35); live check (including DPoP refresh) |
| GO2 | Built: Google links (`vertex`, `pubsub`, `fcm`, and `workspace` by domain-wide delegation through IAM `signJwt`, no key) | Live checks (live-checks §2.1, §2.1a) |
| GO3 | Built: Google sign-in link, `require.google`, `group` gates, RISC receiver `POST /api/v1/ssf/google`, daily Directory sync (`PUT /api/v1/google/directory/<link>`) | Register the RISC stream (needs GO1); live checks (§2.1c) |
| GO4 | Mostly: routes `/api/v1/google/routes` for Calendar and Drive channels, Forms/Chat/Meet through Pub/Sub (`POST /api/v1/google/push`), Gmail watch on workspace links (`POST /api/v1/google/push/<link>`) | subetha `google` ingest for customer Pub/Sub (§8.3); live checks (§2.1b) |
| GO5 | Built: cronly `google` actions; subetha `as_me` Gmail | Live check |
| GO6 | Partly: subetha Google Chat `webhook` mode and `as_me` posts | Chat app (`app` mode, needs GO8) |
| GO7 | Partly: Antigravity plugin and Gemini CLI extension from the shared source (Gemini CLI 0.72.0 checked in CI), Antigravity CIMD client, Gemini Enterprise registered-client preset, ADK recipe | Connected Apps Platform registration and gallery listing (D35); Gemini Enterprise admin guide; live checks |
| GO8 | Partly: HTTP-runtime Workspace add-on manifest (`/workspace-addon/manifest.json`) and callback (`/workspace-addon/event`) behind `google_workspace_addon` (`src/services/google-workspace-addon.js`: Google JWKS ID-token verification, linked `google` identity lookup without auto-creating accounts, Gmail/Calendar/Drive/Docs/Sheets/Slides Card v2 responses, `hashbin.org`/`cronly.org` link previews, §12.1) | `workspace.devicebasedauth.org` route, Marketplace listing (D35), live check |
| GO9 | Partly: Workspace Studio `workflowAction` steps in `/workspace-addon/manifest.json` & `/workspace-addon/event` (`publish_hashbin`, `notify_subetha`, `schedule_cronly`); Apps Script ID-token exchange and `DBA.fetch` library source (behind `google_apps_script_workloads`), Data Studio connector source (`packages/looker-studio/`), AppSheet recipe | Sheets functions; library publication; live check (§2.6) |
| GO10 | Built: `google` trust policies, including exact SPIFFE Agent Identity | Live check |
| GO11 | Partly: Firebase Identity Platform OIDC preset and CI sample; `Google-Agent` Web Bot Auth; DBSC helpers in `@devicebasedauth/verify` (`packages/verify/src/dbsc.js`: `Secure-Session-Registration`, `Secure-Session-Challenge`, ES256/RS256 `dbsc+jwt` proof verification, Session Instructions, §15.1); `digital_credential` gate kind behind `google_digital_credentials` (`src/services/digital-credentials.js`: OpenID4VP DC API + ISO 18013-5 mdoc COSE_Sign1/MSO/X.509 trust-list/holder-binding verifier storing only verdict and issuer, §15.2) | Wiring DBSC endpoints in sibling sites + live Chrome check (§15.1); `DIGITAL_CREDENTIAL_TRUST_ROOTS` + D35 relying-party registration + approval-page browser hookup (§15.2); Android sample sign-in and Chrome extension (§15.3); keyless FCM (§15.4) |
| GO12 | Mostly: `POST /api/v1/google/import` (Drive file at a revision, Doc/Sheet/Slides export, Photos Picker item) with provenance; hashbin import sources, sync and publish back; AI Studio and Canvas in `dba enhance-check` | Live check |
| GO13 | Built: Vertex adapter (`POST /api/v1/gemini/generate`, Claude on Vertex through `claude:*`), operator-paid Gemini behind `operator_payers` | Live check (§2.1) |
| GO14 | Built: cronly `ai`, subetha transforms and hashbin steps take `provider: google` | Live runs |
| GO15 | Built: fakes, vectors and joined-stack proofs alongside each phase | The live checks above |

## 4. Google facts the remaining work depends on

The capability survey's conclusions are built into §6–§17; these facts still shape what is left.

- **Scope tiers.** Non-sensitive (`drive.file`, `chat.bot`) and sensitive (`gmail.send`,
  `spreadsheets`, `documents`, Chat create/spaces; Calendar, Tasks, Forms believed sensitive,
  **unverified**) need brand and scope verification (days, a demo video). Restricted scopes (Gmail
  read/modify/metadata, `drive`, `drive.readonly`) add a yearly CASA assessment, which is why the
  operator client avoids them (D33). Unverified apps are capped at 100 users; "Testing" tokens last
  7 days.
- **Refresh tokens** end after 6 months unused, on password change (Gmail scopes), beyond 100 per
  account per client, or by admin policy; revoking removes the grant for every client in the
  project. Google's DPoP binding for refresh tokens (ES256; access tokens stay bearer) is what §6.3
  adds.
- **Workspace API tiers**: Standard (free) and Scaled (billed per 1K calls from 2027-04-01); from
  2027-02-01 AI agents calling REST directly get Standard quotas only.
- **Workspace add-ons** (GO8): one HTTP-runtime add-on serves Gmail, Calendar, Chat, Docs, Drive,
  Meet, Sheets and Slides, with a Google ID token per request; Chat apps are built as add-ons
  (their interaction tokens come from the add-ons service account) and need the operator to hold a
  Workspace account. Workspace Studio steps and starters come from the same add-on. Whether the
  Marketplace charges a listing fee is **unverified**.
- **DBSC** (GO11): Chrome 146+ on Windows; other platforms **unverified**. **Digital Credentials
  API**: Chrome 141+, Safari 26, OpenID4VP and ISO mdoc; Google Wallet IDs need a free
  relying-party registration. **FCM** accepts any Google credential with `firebase.messaging`;
  federated (WIF) tokens are **unverified**. Firebase custom OIDC providers need Identity Platform.
- **Connected Apps Platform** β (Gemini app, US waitlist): OAuth 2.1 with DCR, redirects under
  `https://oauth-redirect.googleusercontent.com/r/`, non-rotating refresh tokens.

**Retired or ending — do not build on:** Jules (shut down 2026-12-31); Gemini CLI and Code Assist
IDE extensions for consumer plans (use Antigravity); Code Assist for GitHub; Firebase Studio (shut
down 2027-03-22); Firebase Dynamic Links; the Photos Library API for non-app content; the Meet
Media API (2027-01-15); Apps Script's Rhino runtime and Contacts service; Workspace Events v1beta
for Chat/Meet; Container Registry; the global HTTP batch endpoint. Gemini model versions retire on
a published schedule: grants name allow-listed models.

## 5. Shared with B12–B15

| Piece | Built in → combined ID | Google adds |
|-------|----------|-------------|
| Operator app, audience, token handout and grant-enforcing proxy | GH1/MS1 → VX3 | `googleapis.com` audience on a `ProviderDO` (§6). Token store, proxy checks, route records, event queue and subscription renewal are one provider-neutral **data-platform core**, built in whichever of GH1/MS1/GO1 comes first |
| Authorization server, connector records, confidential and registered clients | AN1/OA1/MS7 → VX6 | Antigravity's CIMD client and redirect; Gemini CLI loopback DCR; DCR-required Connected Apps redirects with **non-rotating refresh tokens** per client; registered confidential clients for Gemini Enterprise, Data Studio and Firebase (§11, §12, §15.4) |
| Site MCP servers, gateway, plugin source, MCP Apps | AN2–AN4/OA3/MS7 → VX8 | A fourth build: an Antigravity plugin with a Gemini CLI extension manifest (§11.1) |
| Agent keys `dbag_` | AN5 → VX9 | AppSheet webhooks |
| Workload issuer and provider links | AN6/OA6/MS2 → VX2 | `provider: "google"`, `aud` = the WIF provider name, a **weekly** negative probe (Google conditions are editable CEL, §7.2) |
| Broker core | AN7/OA7/MS11 → VX10 | Vertex adapter, `gemini:*` grants, a Google link as a payer for `claude:*`, keyless operator payer (§17) |
| Event routes at DBA and webhook ingest at subetha | GH4/AN9/MS4 → VX4 | Pub/Sub push at DBA; `/v1/ingest/google/<id>` at subetha (§8) |
| Identity links, `require.*`, group gates | GH2/GH7, AN10, OA10, MS3 → VX7 | `require.google`, Google group gate, and a **shared SSF receiver** (new, §13.3) |
| Workload trust policies | GH3/MS10 → VX5 | `google` kind for Google-signed ID tokens, incl. Agent Identity (§14.1) |
| Chat transport modes | MS6 (Teams) → VX11 | Google Chat `webhook`, `app`, `as_me` (§10) |
| Office add-in, Excel functions, Power Platform | MS8/MS9 → VX8 | Workspace add-on, Workspace Studio, Sheets functions, Apps Script, AppSheet, Data Studio (§12) |
| Shared origins in the frame | GH (`github.io`), MS9 (`*.sharepoint.com`) → VX13 | `*.googleusercontent.com` (Apps Script HTML) (§12.2) |
| Provenance statements | GH5/AN11/OA11/MS13 → VX12 | Google source kinds, AI Studio and Canvas (§16) |
| Agent-browser rules (Web Bot Auth) | OA10 → VX13 | `Google-Agent` signatures (§15.3) |
| Fakes and vectors | AN12/OA12/MS14 → VX14 | Google fakes (§19) |

## 6. The operator Google OAuth client (GO1)

### 6.1 Registration (ops, D35)

- One Google Cloud project `dba-google` in the operator's organization (owned through a Workspace
  account, which Chat apps require): an **External** consent screen in production, verified brand
  (`devicebasedauth.org` in Search Console, privacy and terms pages on the domain), and one web
  client with redirect `https://devicebasedauth.org/google/callback`. Google offers no keyless
  option for user OAuth, so its client secret is a Worker secret; alone it reaches no user data
  (§6.3).
- Everything else the operator does on Google Cloud (Chat app, Pub/Sub, Vertex, FCM) runs as
  service accounts reached by **WIF from DBA's workload issuer** (`sub` = `dba:operator:google`),
  so no service-account key exists.
- **Scopes as a menu**, requested incrementally: `openid email profile`, `drive.file`,
  `gmail.send`, `calendar.events` (or the narrower `calendar.app.created`), `spreadsheets`,
  `documents`, `presentations`, `tasks`, `forms.responses.readonly`, `chat.messages.create`,
  `chat.spaces.readonly`, `meetings.space.readonly`. No restricted scope (D33).
- Quotas: Workspace APIs move to Standard/Scaled tiers (billing from 2027-04-01); the operator
  project stays on Standard; a route that needs Scaled passes its cost through (§20).

### 6.2 Consent and account kinds

"Connect Google" on DBA runs authorization code + PKCE with `access_type=offline`, checks `hd`
server-side, and stores `{ sub, email, hd?, kind: "personal" | "workspace", scopes granted }` in
`ProviderDO`. Granular consent means some ticked scopes may be missing; grants needing them are
refused with `google_scope_missing` and a "grant more" link. When a Workspace admin restricts
third-party apps, DBA offers the admin-install link (Marketplace, §12.1) or a Google link (§7).
The UI shows per kind what works: Meet events and incoming webhooks are Workspace-only; Gmail
reading is link-only; personal accounts get mail events by forwarding to subetha (§8.2).

### 6.3 Tokens

As MS1: refresh tokens encrypted per account, never returned or logged; Google tokens leave DBA
only through §6.4 handout; DBA's DPoP-bound credentials remain what devices, jobs and agents hold.
DBA also binds each stored refresh token with **Google's DPoP support** (announced 2026-10-15;
ES256; a per-account key stored encrypted apart from the tokens), so a leaked token store plus the
client secret is still not enough; Google access tokens stay bearer. Revocation at Google removes
the grant for every client in the project, so DBA revokes only when no grant still needs it.

### 6.4 Grants, handout and proxy

First-party audience `googleapis.com` (enforced by DBA, like `github.com` and
`graph.microsoft.com`):

| DBA action | Google scope | Resources |
|------------|--------------|-----------|
| `google:gmail:send` / `:read` | `gmail.send` / delegated link | `mailbox:me`, `mailbox:<email>` (link) |
| `google:calendar:read` / `:write` | `calendar.events` | `calendar:<id>` |
| `google:drive:read` / `:write` | `drive.file` (link: `drive`) | `file:<id>`, `folder:<id>` (link) |
| `google:sheets:write` | `spreadsheets` | `sheet:<id>/range:<A1>` |
| `google:docs:write` / `google:slides:write` | `documents` / `presentations` | `file:<id>` |
| `google:tasks:write` | `tasks` | `tasklist:<id>` |
| `google:forms:read` | `forms.responses.readonly` | `form:<id>` |
| `google:chat:send` | `chat.messages.create` / Chat app | `space:<id>` |
| `google:directory:read` | delegated link | `group:<id>` |

Resources use ids; names are display only. As GH1 and MS1: **handout** (`POST
/api/v1/google/token`) returns an access token only for grants without file, range or mailbox
resources (a Google token cannot be narrowed below scopes); the **proxy** (`ANY
/api/v1/google/proxy/<api>/<version>/...`, allow-listed hosts only) enforces everything else and is
the default. It backs off on 429 and `rateLimitExceeded`, refuses with 429 `google_throttled`
instead of looping, passes resumable-upload session URIs without the `Authorization` header, and
returns Google errors as `{ error, code: "google_<status>", google: { reason, message } }`. Both are
billable (D37 `provider_token`, `provider_proxy`).

## 7. Google links (GO2)

### 7.1 Workload issuer for Google

WIF accepts ES256, so AN6's issuer `https://devicebasedauth.org/workload` serves Google with its
existing keys (≤ 8 keys if a project uploads the JWKS instead of using discovery). `aud` is always
the exact provider resource name (`//iam.googleapis.com/projects/<n>/locations/global/
workloadIdentityPools/<pool>/providers/<provider>`), so a Google token is never valid for another
provider. `sub` is DBA-generated (`dba:acct:<account>:link:<link id>`, under Google's 127-byte
limit), lifetime ≤ 5 minutes, unique `jti`.

### 7.2 Links

A provider link `{ provider: "google", project_number, pool, provider_id, service_account?,
kind: "workspace" | "vertex" | "pubsub" | "fcm" (any combination), delegated_scopes?, region,
allowed operations, monthly cap }`:

1. On DBA the user creates the link; DBA shows the issuer, audience and exact subject plus a
   `gcloud` script and a Terraform snippet that create the pool, the provider with the attribute
   condition **`assertion.sub == "<subject>"`**, and the least binding: `roles/aiplatform.user` on
   the project for Vertex (direct `principal://…/subject/<sub>` access); `roles/pubsub.subscriber`
   on named subscriptions; `roles/firebasecloudmessaging.admin` for FCM; for delegation, a
   dedicated service account on which the principal holds `roles/iam.serviceAccountTokenCreator`.
2. DBA verifies by exchanging at `sts.googleapis.com` and calling a harmless endpoint (Vertex
   models list, `iam.serviceAccounts.get`, Pub/Sub `subscriptions.get`).
3. **Negative probe**: a token with a fresh random subject must be refused (B14). Google conditions
   are CEL the project owner can edit at any time, so unlike Entra's exact matching (MS2) the probe
   repeats **weekly** and before re-enabling a link that failed.
4. Siblings ask DBA (J2 service token) for a link access token; DBA mints, exchanges, caches for
   its lifetime and returns it only for operations the link allows; siblings never see the
   workload JWT. Workspace calls on a link still go through the §6.4 proxy.

### 7.3 Domain-wide delegation

For a `workspace` link a Workspace super admin grants the service account's client id the listed
scopes (a second super admin may have to approve; changes take up to 24 hours). DBA signs the
delegation JWT through IAM `signJwt` (`sub` = the target user, ≤ 1 hour) and exchanges it, so no
key exists — the route Google's own best practices recommend. Delegation reaches **every user in
the domain** and cannot be limited to OUs; DBA narrows it with grant resources
(`mailbox:<email>`), the setup says so plainly, and recommends one service account per purpose.
This is the only route to Gmail reading and `users.watch` (D33).

## 8. Google events (GO4)

### 8.1 At DBA

DBA owns the subscriptions (it holds the tokens), so deliveries land at DBA, as MS4's do:

- **Google event routes** (dashboard, `POST /api/v1/google/routes`): a source (Drive file, folder
  or shared drive; Calendar; Chat space; Meet space; Form; Gmail mailbox on a delegated link; or a
  Pub/Sub subscription on a link), filters and destinations (subetha topic, cronly trigger, signed
  webhook), as GH4/MS4 routes.
- Sources by mechanism: **Workspace Events API** for Drive (GA 2026-05-18), Chat and Meet
  (CloudEvents to Pub/Sub; 7-day subscriptions without resource data); Gmail `users.watch` and
  Forms watches to Pub/Sub; Calendar (and Drive where the Events API does not reach) by web-hook
  channels. Pub/Sub topics live in DBA's operator project, or in the link's project for delegated
  Gmail.
- `POST /api/v1/google/push` (operator topic) and `POST /api/v1/google/push/<link id>` (a
  workspace link's own topic, for its Gmail mailboxes) (PUBLIC) receive Pub/Sub pushes: each checks
  the Google-signed
  OIDC token (`iss`, `aud` = this URL, `email` = the route's expected service account,
  `email_verified`), queues the message in `ProviderDO` and returns 204. `POST
  /api/v1/google/channels` receives channel calls, checks `X-Goog-Channel-Token` (random per
  channel) and queues the same way.
- The DO alarm fetches the change through the proxy with the route owner's grant (`history.list`,
  `changes.list`, `events.list` with sync tokens, Events API payloads), trims it to a J7 site event
  (`google.drive.file.updated`, `google.calendar.event.changed`, `google.chat.message.created`,
  `google.meet.transcript.ready`, `google.forms.response.created`, `google.gmail.received`, ≤ 2 KiB)
  and delivers. It deduplicates on message id (Pub/Sub is at-least-once) and polls Gmail history
  daily, since Gmail drops notifications above one per second per user.
- The hourly cron renews watches (daily for Gmail, before 7 days for Forms), channels (Drive files
  daily, changes weekly) and Events API subscriptions at two-thirds of their lifetime, and catches
  up from the last history id or sync token after any gap.

### 8.2 Mail without restricted scopes

Personal accounts (and Workspace users without a delegated link) create a Gmail filter that
forwards chosen mail to their subetha inbound address (`<handle>.<name>@in.subetha.us`); subetha
publishes it to the topic and cronly triggers from it as from any J7 event. The guide covers
Gmail's forwarding confirmation step.

### 8.3 Customer Pub/Sub into subetha

Any Pub/Sub topic in the user's project (Cloud Build, Storage, Eventarc Advanced via Pub/Sub,
budget alerts) can push to subetha's provider-neutral ingest `/v1/ingest/google/<id>`, which
verifies the OIDC token against the expected service account and audience and republishes a thin
event to a topic.

## 9. The sites acting on Google (GO5)

All calls go through the §6.4 proxy with the caller's DBA grant.

- **cronly**: a typed `google` action (beside `http`, `javascript`, `github`, `ai`, `microsoft`):
  `send_gmail`, `create_event`, `append_sheet_row`, `create_doc_from_template`, `create_task`,
  `upload_drive_file`, `post_chat_message`, `google` (allow-listed request). It uses the job's
  delegated DBA credential (J6) and fails with "needs approval", "needs scope" or "needs admin"
  states.
- **subetha**: a `gmail` transport (send as the user, for recipients who expect their address) and
  the `google_chat` transport (§10).
- **hashbin**: import and publish back (§16).

## 10. Google Chat (GO6)

### 10.1 subetha `google_chat` transport

| Mode | How | Accounts | Notes |
|------|-----|----------|-------|
| `webhook` | An incoming webhook URL the user creates in the space | Business/Enterprise Workspace | No app or consent; URL stored write-only; 1 message/s per space; outbound only |
| `app` | The DBA Chat app (app authentication, `chat.bot`, keyless via WIF) | Workspace and personal | The app must be added to the space; cards; inbound messages and slash commands → topic |
| `as_me` | `chat.messages.create` through the proxy with the user's grant | Workspace and personal | Posts as the user; mentions neutralised unless allowed |

Messages are escaped and rate-limited per space; digests are suggested for busy topics.

### 10.2 Chat app

Built as part of the Workspace add-on (§12.1; Chat apps as add-ons are GA): slash commands
`/hashbin` (find or publish), `/cronly` (status, run now), `/subetha subscribe <topic>`.
Interaction requests are accepted only with a Google-signed token from the add-on's service agent
(`service-<project number>@gcp-sa-gsuiteaddons.iam.gserviceaccount.com`) for the endpoint URL.
Buttons that approve anything open devicebasedauth.org (B13 §7.3 rule); gates are never answered
in Chat.

## 11. Gemini clients and agents (GO7)

### 11.1 Antigravity, Gemini CLI and Code Assist

- The shared plugin source (AN4/OA3/MS7) gains a fourth build, an **Antigravity plugin**
  (`mcp_config.json` with `serverUrl` = the gateway `https://devicebasedauth.org/mcp/all`, skills
  from the same `SKILL.md` files, no hooks), plus a **Gemini CLI extension** manifest from the same
  build (`gemini-extension.json` with `httpUrl`, a generated `GEMINI.md`, TOML commands) for Gemini
  CLI on paid keys and Code Assist Standard/Enterprise. Published at
  `github.com/devicebasedauth/gemini-plugin` and listed in the Gemini CLI gallery; a test fails
  when either drifts.
- Antigravity signs in with its **CIMD** client (`https://antigravity.google/oauth/
  client-metadata.json`, redirect `https://antigravity.google/oauth-callback`); AN1 already
  supports CIMD and adds that redirect to the allow-list. Gemini CLI uses DCR with a loopback
  redirect (AN1 already allows loopback) and checks `iss` (RFC 9207, AN1).
- The local `dba mcp` server (S13 key store) is the strongest path, as the MCPB extension is for
  Claude Desktop. `run-gemini-cli` in GitHub Actions uses GH3's `setup-dba` for the sites and its
  own WIF for Vertex; the docs show both in one workflow.

### 11.2 Gemini Enterprise, ADK and Agent Runtime

An admin guide adds the gateway as a **custom MCP server** data store (Streamable HTTP; an admin
first allows it in the org policy and lists our hosts as allowed egress) using a confidential
client registered on DBA's Clients page (MS7) with redirect
`https://vertexaisearch.cloud.google.com/oauth-redirect`. ADK agents reach the gateway through
`McpToolset`; agents on Agent Runtime authenticate as themselves with §14.1, so no secret sits in
the agent. Partner agents sold through Google Cloud Marketplace are out of scope (Stripe only); an
A2A Agent Card waits until a client needs it (§21).

### 11.3 The Gemini app (Connected Apps Platform β)

Register the gateway on the Connected Apps Platform (β, US, D35) so Gemini app users can connect
it. Its OAuth needs DCR (AN1 has it), redirects under `https://oauth-redirect.googleusercontent.com/`
(and the sandbox/test hosts), and refresh tokens that are **not rotated** for persistent linking:
connector records gain a per-client "stable refresh token" flag, still revocable from the record.
Developer mode (gemini.google.com/devmode) is the pre-listing test.

### 11.4 Google's own Workspace MCP servers

Google's Gmail, Drive, Docs, Sheets, Calendar, Chat, Tasks and People MCP servers (GA 2026-11-24)
let AI clients act on Workspace directly. The gateway never wraps them; the guides show a client
with both connected — Google's servers for Workspace, the gateway for the sites — and DBA's
`googleapis.com` grants govern only what the sites and their jobs do.

## 12. Workspace surfaces and low-code (GO8, GO9)

### 12.1 Workspace add-on and link previews (GO8)

One add-on on the HTTP runtime, served by DBA at `workspace.devicebasedauth.org`:

- **Gmail**: "Notify through subetha", "Follow up with cronly" (a job from the message id; no body
  unless chosen), "Publish attachment to hashbin". **Calendar**: "Remind through subetha",
  "Schedule a cronly job at this event". **Drive, Docs, Sheets, Slides**: "Publish to hashbin" for
  the open file (provenance §16), "Keep in sync". **Chat**: the Chat app (§10.2).
- **Link previews** for hashbin and cronly URLs (`workspace.linkpreview`) and **resource creation**
  from the @ menu (`workspace.linkcreate`, "New hashbin page").
- Each request carries Google-signed ID tokens; DBA maps the user's `sub` to a linked DBA account
  (§13.1) and acts with that account's connector record "Workspace add-on" (AN1), so no site token
  is stored in Google. A user without a link gets a custom authorization prompt that opens
  devicebasedauth.org. Granular consent is handled per action.
- Workspace Marketplace listing (Public, with Individual and Admin install; D35).

### 12.2 Workspace Studio, Apps Script, Sheets, AppSheet, Data Studio (GO9)

- **Workspace Studio**: the same add-on declares steps (`workflowAction`) "Publish to hashbin",
  "Notify through subetha", "Schedule with cronly" and a starter (`workflowTrigger`) "When a
  subetha topic receives a message", each acting with the linked account's connector record.
- **Apps Script library `DBA`**: `DBA.fetch(url, options)` exchanges `ScriptApp.getIdentityToken()`
  (`aud` = the script project's OAuth client id) under a `google` trust policy (§14.1) matching that
  client id and the user's `sub`, and receives the bearer form (one audience, ≤ 5 minutes,
  `dba-access+jwt`, GH3 §7.2), since Apps Script cannot hold a non-extractable key. Apps Script
  HTML runs on shared `*.googleusercontent.com` origins, which the frame treats as shared (warning
  on approval).
  As built: `match: { apps_script_client_id, subject }` pins the script's audience and effective
  user's immutable `sub` (and `azp`, when present); `wl.google` names both. It reuses the bearer
  form and price; `google_apps_script_workloads` stays off in production until a live Google
  check. The library source is [packages/apps-script](../packages/apps-script/README.md), with a
  CI-executed notification example; library publication is left. The helper preserves single-use exchange:
  repeated Google ID tokens reuse the saved DBA token until expiry, then fail until Google
  provides a fresh ID token (no automatic retry of writes).
- **Sheets functions** in the add-on: `=HASHBIN_URL(alias)`, `=CRONLY_NEXT_RUN(job)` for public
  data only (custom functions run without the user's authorization).
- **AppSheet**: "Call a webhook" tasks reach the sites with a narrow `dbag_` key (AN5); the guide
  shows a hashbin publish and a subetha notify.
- **Data Studio**: community connectors for DBA spend, cronly runs and subetha topic statistics,
  OAuth2 through DBA as a registered confidential client (MS7 Clients page).

## 13. Google identity on DBA (GO3)

### 13.1 Linking

"Link Google" (§6.2 flow with `openid email profile`) stores `{ sub, email, hd?, kind }`; `sub` is
the identity, email display only. One Google identity links to at most one DBA account; relinking
needs an unlink and notifies both. Clerk's Google sign-in on the four sites is a sign-in method
only; after it DBA offers "Link this account". The joined view gains `google: { kind, hd?, email
}`, readable by siblings with `dba:identity:read` (GH2).

### 13.2 In grants and gates

- `require.google: { hd, group_id? }`: holds while the linked identity's verified `hd` matches and
  it is a member of the group, checked online and by periodic confirmation (B7 `confirm`) from a
  membership cache in `RosterDO`. Membership comes from Directory `members.hasMember` on a
  delegated link (Groups Reader role; nested groups only within one domain) or Cloud Identity
  `checkTransitiveMembership` where the edition offers it. As built, a daily Directory sync of
  named groups (`members.list` with nested members) on a workspace link, behind
  `google_directory` ([group_gate.md](group_gate.md) G6). Same form as `require.github` and
  `require.entra`; joins them in the spec, vectors and three verifiers.
- **Google group gate** (B7 kind `group`, VX7): "any n members of group X approve", answered on DBA
  by linked identities, as GH7's team gate and MS3's Entra group gate.

### 13.3 Security signals: a shared SSF receiver

DBA registers a **Shared Signals receiver** (`POST /api/v1/ssf/google`, RFC 8417 Security Event
Tokens, provider-neutral) with Google's RISC stream API (`v1beta`) for the operator client. For a
linked `sub`: `sessions-revoked`, `tokens-revoked` and `account-credential-change-required`
un-confirm credentials that depend on `require.google` and drop the stored refresh token;
`account-disabled` (hijacking) revokes them and alerts the account's chosen subetha topic. Events
are deduplicated on `jti`, answered 202, used only for security, and discarded for unknown
subjects. **RISC sends nothing for Workspace users**, so Workspace offboarding (suspension, group
removal) comes from the membership-cache refresh and, on delegated links, Directory checks. The
receiver is provider-neutral so Entra (B15) and others can use it if they transmit SSF/CAEP.

## 14. Workloads (GO10)

### 14.1 Google workloads → the four sites

GH3's trust policies gain a `google` kind: the workload sends a Google-signed ID token with `aud`
= `https://devicebasedauth.org` (Cloud Run callers may use `X-Serverless-Authorization`) plus an
ephemeral P-256 public key; DBA checks the signature, `iss` (`https://accounts.google.com`),
`aud`, `exp`, the service account's **unique id** (`sub`, never only its email) and optional claims
(`google.compute_engine.project_id`, `azp`), and issues a workload credential (`wl: { google:
{ sub, email, project } }`) bound to the ephemeral key. Cloud Run, GKE, Compute Engine and agents
with **Agent Identity** (Agent Runtime, Gemini Enterprise; their OIDC tokens name a SPIFFE
principal, matched exactly) use it; Apps Script uses the bearer form (§12.2). `setup-dba` gains a
Cloud Build step later.

### 14.2 The sites → Google Cloud

Links (§7): Vertex (§17), the user's Pub/Sub subscriptions (§8.3), and **keyless FCM** (§15.4).

## 15. Android, Chrome and Firebase (GO11)

### 15.1 Device Bound Session Credentials

Where Chrome supports DBSC (Chrome 146+ on Windows; other platforms as they ship), the sites' own
sessions from "Sign in with devicebasedauth.org" (S2, hashbin S25) answer `Secure-Session-
Registration` and the refresh challenge, so their short-lived cookies are refreshed only by proof
from a TPM-held key. It protects cookies the way DBA's device keys protect API calls; Clerk
sessions are left to Clerk. Browsers without DBSC keep today's cookies.

### 15.2 Digital credentials as a gate

A new gate kind `digital_credential` (B7): DBA requests chosen claims (age over 18, name, issuing
state) through the Digital Credentials API (Chrome 141+, Safari 26) with OpenID4VP, verifies the
mdoc issuer against a pinned trust list (AAMVA's for US licences) and keeps only the verdict and
issuer, never the document. Google Wallet IDs need a free relying-party registration (D35).
Offline verifiers see only the confirmation.

### 15.3 Android and Chrome apps, agent traffic

- The Android sample signs in to DBA with Credential Manager passkeys and keeps its device key in
  StrongBox with attestation (B5); it never sells top-ups in the app (Play policy).
- A **Chrome extension** (Manifest V3, Chrome Web Store): "Publish this page or selection to
  hashbin", "Watch this page with cronly", subetha notifications. Its device key is non-extractable
  in the extension's origin; approvals open devicebasedauth.org.
- B14's agent-traffic rules recognise `Google-Agent` Web Bot Auth signatures (`Signature-Agent:
  g="https://agent.bot.goog"`, keys from its signatures directory); unsigned agent traffic is
  treated as an agent browser where detected, and sensitive actions are refused either way.

### 15.4 Firebase

- Firebase apps on Identity Platform add devicebasedauth.org as an **OIDC provider** (code flow, a
  confidential client from the MS7 Clients page); a CI-executed sample shows it, and Firebase
  Hosting and App Hosting origins work with the frame (S16).
- **Keyless FCM**: subetha's customer push credentials may be a Google link of kind `fcm` instead
  of an uploaded service-account JSON; subetha asks DBA for a link token per send batch. Uploads
  stay supported, marked "legacy". The operator's FCM moves to WIF too (`dba:operator:google`).
  Confirm FCM accepts federated tokens before removing `FCM_SERVICE_ACCOUNT`.

## 16. Documents and pages (GO12)

- **Import** a Drive file picked with the Picker at a fixed revision (file id + `headRevisionId`,
  never a moving path): as-is, or exported (PDF, HTML, Markdown for Docs, xlsx/csv for Sheets;
  exports cap at 10 MB). `hashbin publish --from-google <link>`, an MCP tool and the add-on all
  use the proxy with the user's grant. Photos come through the Photos Picker. Provenance: source
  kind (`google.drive`, `google.docs|sheets|slides`, `google.photos`), file id, revision,
  publishing account, hash and DBA's signed statement (shared with GH5/AN11/MS13).
- **Keep in sync**: a `google.drive.file.updated` route (§8) re-imports and republishes under the
  same alias, notifying subscribers through subetha.
- **Living sheets**: a cronly job reads a range, renders it (optionally through the broker) and
  publishes a new version on a schedule.
- **AI Studio apps and Gemini Canvas**: an app exported from AI Studio (ZIP or GitHub) or a Canvas
  page is published to hashbin with source kind `google.ai_studio` or `google.gemini_canvas`, then
  enhanced with the sites (AN11 §12.2's steps). An exported app expects `GEMINI_API_KEY`; hashbin
  refuses to publish one and rewires model calls to the broker through the frame.
- **Back into Google**: publish a hashbin page as a Drive file (`drive.file`), embed it in Google
  Sites, or add its URL to NotebookLM.

## 17. Sites call Gemini and Claude on Vertex (GO13)

### 17.1 Grants and the adapter

New audience `gemini`:

| Action | Grant fields |
|--------|--------------|
| `gemini:generate` | `models` allow-list, `max_output_tokens`, `tools` allow-list (Search grounding, URL context, code execution off by default), `billing: ["link", "balance"]`, `link`, `limits.spend_usd_per_month` |
| `gemini:batch` | `link` or `balance`, `models`, `limits` |

`POST /api/v1/gemini/generate` (siblings with a J2 service token, or a J6 job credential) runs the
shared broker core: grant check, maximum cost from `countTokens` plus `max_output_tokens`, payer
choice, reservation, ledger and refusal codes. Payers:

- **link** — the user's project on Vertex with the link's token, billed by Google to them.
- **balance** — reserve the maximum in µ$ and call Vertex as the operator through WIF
  (`dba:operator:google`); the operator project has budget notifications and per-model quotas.

`claude:messages` (B13) with a Google link of kind `vertex` calls Claude on Vertex
(`publishers/anthropic/models/<m>:streamRawPredict` on the global endpoint unless the link names a
region, `anthropic_version: "vertex-2023-10-16"`, `count-tokens:rawPredict` for the bound),
mapping the grant's `models` to Vertex model ids; the user enables the model's Marketplace
entitlement first. Model names follow Google's retirement notices: the grant allow-list, not a
pinned version, decides.

### 17.2 Hygiene and Google's data rules

As AN7/OA7/MS11: no prompt or output logged; site content passed as data; tools off unless granted;
structured outputs for actions; a per-account HMAC as the end-user id. Operator-paid calls use
Vertex with implicit caching and session resumption off and no Search grounding (which is never
zero-retention), and never the Developer API's unpaid tier (which trains on content). **Google user
data** from §6.4 reaches a model only for a user-facing feature the user asked for, under Google's
Limited Use rules: never for training, never to a provider or mode that trains on it, disclosed in
Terms/Privacy (D35).

### 17.3 Spend

The Sites page gains a "Google" row: links and probe status, this month's proxy and event spend,
broker spend by payer and, when the link's project sends Cloud Billing budget notifications to DBA
(§8.3 path; Google offers no month-to-date cost API), Google's own accrued cost.

## 18. Order of work and IDs

| ID | Phase | Repos | Depends on |
|----|-------|-------|------------|
| GO1 | Operator OAuth client, `ProviderDO`, consent and account kinds, DPoP-bound refresh tokens, `googleapis.com` audience, handout and proxy on the data-platform core (§6) | DBA | **D35** (verification), D34 |
| GO2 | Google links (WIF, weekly negative probe), domain-wide delegation (§7) | DBA | AN6 |
| GO3 | Identity link, joined view, `require.google`, group gate, shared SSF receiver and RISC (§13) | DBA, siblings show it | GO1, J3 |
| GO4 | Workspace Events, watches and channels, routes, renewals and catch-up, Gmail forwarding guide, subetha Google ingest (§8) | DBA, subetha | GO1 or GO2, J7 |
| GO5 | cronly `google` action, subetha `gmail` transport (§9) | cronly, subetha | GO1, J6 |
| GO6 | subetha `google_chat` transport, Chat app (§10) | subetha, DBA | GO8 for `app`; none for `webhook` |
| GO7 | Antigravity/Gemini CLI build, CIMD redirect, Connected Apps, Gemini Enterprise guide, ADK sample, Workspace MCP guide (§11) | DBA | AN1–AN4; D35 for listings |
| GO8 | Workspace add-on, link previews, Marketplace (§12.1) | DBA, siblings | GO1, GO3; D35 |
| GO9 | Workspace Studio steps, Apps Script library, Sheets functions, AppSheet, Data Studio (§12.2) | DBA | GO8, GO10, MS7 clients |
| GO10 | `google` trust policies, incl. Agent Identity (§14.1) | DBA | GH3 exchange |
| GO11 | DBSC, digital-credential gate, Android sample, Chrome extension, Web Bot Auth, Firebase OIDC and keyless FCM (§15) | all four | B7, GO2 |
| GO12 | Drive/Photos import, sync, living sheets, AI Studio and Canvas, publish back (§16) | hashbin | GO1, GO4 |
| GO13 | Vertex adapter, `gemini:*` grants, Claude on Vertex, operator payer, spend row (§17) | DBA, siblings | GO2, AN7/OA7 core |
| GO14 | AI features on Gemini: cronly `ai` action provider `google`, subetha transforms, hashbin steps | cronly, subetha, hashbin | GO13 |
| GO15 | Fakes, vectors, local stack, live checks (§19) | DBA | alongside each phase |

Progress is recorded in STATUS B16 (and B17 for the shared pieces) and in each sibling's STATUS or
PLAN.md.

## 19. Testing and local development (GO15)

No test talks to Google. `test-utils/` gains fakes for `accounts.google.com`/`oauth2.googleapis.com`
(code, refresh with DPoP, granular consent, `invalid_grant`, revoke), `sts.googleapis.com` and IAM
Credentials (WIF exchange with CEL-like conditions, `signJwt` delegation), the Workspace APIs of
§6.4/§9/§16 with 429s, Pub/Sub push with Google-signed OIDC tokens, Workspace Events, Drive and
Calendar channels, add-on and Chat requests, RISC Security Event Tokens, Vertex (Gemini and
`rawPredict` for Claude) and a `Google-Agent` signer. Conformance vectors: `require.google`,
`wl.google`, SSF events, digital-credential gate results. The J9 stack runs fake Antigravity (CIMD)
and Gemini CLI (DCR, loopback) clients against every site. Live checks (owner, D35): a personal
account and a Workspace test domain, a link with Vertex and delegation, a Chat space via each mode,
Antigravity and Gemini CLI with the plugin, Gemini Enterprise and Gemini app developer mode, the
add-on and a Studio step, a RISC test event, DBSC on Windows Chrome, a Wallet ID from a test issuer.

## 20. Cost and pricing (D37)

The operations are members of the D37 families ([vendor_integrations.md](vendor_integrations.md)
§6): `provider_token`, `provider_proxy`, `provider_event`, `provider_watch` and
`provider_watch_event`, `link_token`, `workload_exchange`, `broker_fee` for Gemini and
operator-paid tokens at `ceil(1.64 × list cost) + fixed`, `directory_sync`/`directory_fact`,
subetha `chat_delivery` and `ingest_delivery`, hashbin `import`; later `digital_credential`.
Counts are in `OPERATIONS` and `src/cost-counts.test.js`. Workspace APIs are free on the Standard
Tier; a route that needs the Scaled Tier passes its per-call cost through
(`google_workspace_scaled_tier`). RISC events and link probes are bounded operator costs (L10
monitor).

## 21. Open decisions and later ideas

- **D35 — Google registrations and terms** (ops/legal): the operator's Workspace account, Google
  Cloud organization and projects (OAuth client, Chat app, Pub/Sub, Vertex with budget
  notifications and quotas); brand and sensitive-scope verification; RISC receiver registration;
  Workspace Marketplace (add-on, Chat app; confirm whether a listing fee applies), Chrome Web
  Store, Gemini CLI gallery and Connected Apps Platform listings; Google Wallet relying-party
  registration; Android developer verification for sample apps; Terms/Privacy on all four sites
  for Google identity links (`sub`, email, `hd`), encrypted refresh tokens, membership caches,
  Workspace data through the proxy under the Google API Services User Data Policy (Limited Use),
  digital-credential verdicts and Google as a subprocessor for Vertex calls (L11).
- **Restricted scopes and CASA**: reopen if customers ask for Gmail reading or whole-Drive access
  without a Google link.
- **Preview and unverified exposure.** Connected Apps Platform, Gemini Enterprise custom MCP,
  Agent Identity, DBSC beyond Windows, WIF tokens for FCM, Calendar/Tasks/Forms scope tiers and
  Google OAuth DPoP each sit behind a flag with a fallback (other clients, ADK agents, Google ID
  tokens, plain cookies, uploaded FCM credentials, scopes requested as found, unbound refresh
  tokens).
- Later: an A2A Agent Card for the gateway; AP2 v0.2 mandates and UCP backed by DBA grants with
  spend caps; DBA as a Workspace SSO identity provider transmitting CAEP session revocations to
  Workspace's SSF receiver (β); Workspace client-side encryption with DBA-gated key access; Model
  Armor screening; BigQuery and Cloud Storage exports; YouTube publishing from cronly; NotebookLM
  Enterprise sources; a geofence picker for `where.areas`; Gemini Live through the frame once a
  browser-safe token path exists for Vertex.
