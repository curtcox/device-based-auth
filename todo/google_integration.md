# Google Workspace, Gemini, Google Cloud, Android and Chrome in composite solutions — plan

Status: **not started** (STATUS B16; decisions D33–D35). Written 2026-11-29 to be picked up cold.
It spans the same four repos as [joined_accounts.md](joined_accounts.md) (B11) and the provider
plans [github_integration.md](github_integration.md) (B12),
[anthropic_integration.md](anthropic_integration.md) (B13),
[openai_integration.md](openai_integration.md) (B14) and
[microsoft_integration.md](microsoft_integration.md) (B15): this one (devicebasedauth.org, "DBA"),
`hashbin.org`, `cronly` and `subetha`, checked out side by side. Each sibling records its part in
its own STATUS/PLAN; this file is the shared design and order. Google is, like Microsoft, both a
**data platform** (an operator app, grants, a proxy, events, identity) and an **AI client and
model host** (connectors, a plugin build, workload links, the broker), and it adds a **device
platform** (Android, Chrome). This plan reuses B12–B15's pieces (§5), mirrors B15's structure so
the two can be read side by side, and changes none of their decisions; §5 lists the small changes
it asks of them.

Facts about Google products were checked against developers.google.com, cloud.google.com,
ai.google.dev, support.google.com and the Workspace Updates blog on 2026-11-29. Items marked β are
preview; items marked **unverified** could not be confirmed from an official page. Re-check each
before building the phase that uses it.

## 1. Goal

Someone with a Google account — a personal Gmail account or a Google Workspace account — should be
able to build one solution out of Google's products and the four sites without pasting long-lived
secrets anywhere, with one consent per solution (plus their Workspace admin's where Google
requires it), one place to see and revoke everything, and spend bounded by DBA grants. Typical
solutions:

1. **Gemini and Google's agents use the sites.** Gemini CLI, Gemini Code Assist, Gemini
   Enterprise, an ADK agent on Agent Engine or Jules publishes to hashbin, schedules with cronly,
   notifies through subetha and reads DBA balances.
2. **The sites act on Google.** A cronly job sends Gmail, adds a Calendar event, appends a Sheets
   row, creates a Task or a Doc; subetha delivers a topic to a Google Chat space or a Gmail
   mailbox; hashbin imports from and publishes back to Drive.
3. **Google events trigger work.** A changed Drive file, a Calendar change, a Chat message, a Form
   response, a Meet transcript, mail (where allowed, §6.2) or any Pub/Sub message becomes a signed
   site event that subetha delivers and cronly reacts to.
4. **Google identity counts.** A Google account links to a DBA account; grants and gates may require
   a Workspace domain or group; Google's own security signals (Cross-Account Protection) and
   leaving the organization revoke what depended on them.
5. **Google Cloud workloads use the sites without secrets** (Cloud Run, Functions, GKE, Agent
   Engine, Apps Script), and the sites reach the user's project and Workspace without holding a
   secret.
6. **Sites call Gemini, and Claude on Vertex AI**, billed to the user's own Google Cloud project
   or, where the grant allows, to their µ$ balance.
7. **Workspace, low-code and devices get the sites built in**: a Workspace add-on and Chat app,
   Apps Script, AppSheet and Looker Studio, Android apps, Chrome sessions bound to the device, and
   official IDs in Google Wallet as a gate.
8. **Docs, Sheets, Slides and AI Studio apps get more capabilities**: published on hashbin with
   provenance, kept alive by cronly, enhanced and republished.

## 2. Owner decisions taken (2026-11-29, D33)

| Question | Choice |
|----------|--------|
| Who holds Google data access | **Both routes**, as D30. (a) One operator-owned Google OAuth client run by DBA: users consent incrementally, DBA alone holds refresh tokens and mints or proxies under ordinary DBA grants; no sibling holds a Google secret. (b) **Google links**: the user's own Google Cloud project trusts DBA's workload issuer by Workload Identity Federation, so DBA gets project tokens with no key anywhere; a Workspace admin may add **domain-wide delegation** to that project's service account for app-only Workspace access. |
| Restricted scopes | **Avoided in the operator app**: no Gmail read/modify and no full-Drive scopes, so no yearly CASA assessment. Drive access is per file through the Google Picker (`drive.file`); Gmail reading and watching only on route (b) or by forwarding mail to subetha. Revisit if customers ask (§20). |
| Surfaces | **All four phased now**: Gemini clients (CLI, Code Assist, Enterprise, ADK/Agent Engine, Jules); a Workspace add-on and a Chat app; low-code (Apps Script, AppSheet, Looker Studio, Sheets functions); Android and Chrome (Credential Manager, Device Bound Session Credentials, an extension, Digital Credentials). |
| Models | **A Vertex AI adapter on the shared broker** (Gemini, and Claude on Vertex) billed to the user's project through a Google link, **plus operator-paid Gemini** charged in µ$ only where the user's grant allows — the B13/B14 shape. The operator's own Google Cloud access is keyless (§7.1). |
| Money (default, as D21/D30) | **Stripe only**; Google Pay offered through Stripe Checkout; free Workspace Marketplace, Chrome Web Store and Gemini CLI gallery listings for discovery. Android apps never sell top-ups in the app. |
| Identity (default, as D21/D24/D27/D30) | **A linked identity on the DBA hub.** Clerk's Google sign-in stays a sign-in method, not a link. |

## 3. What exists today (survey, 2026-11-29)

| | DBA | hashbin.org | cronly | subetha |
|-|-----|-------------|--------|---------|
| Google sign-in | Clerk (Google, GitHub); only the Clerk user id kept | Clerk (Google, GitHub); provider name kept, no Google `sub` | Clerk email + Google | DBA OIDC; Clerk optional |
| Google API use | Android Key Attestation (Google roots pinned, revocation list fail-closed, B5); Web Push to `fcm.googleapis.com` | AI host `gemini` route: browser-side bring-your-own key | none; SSRF guard blocks `metadata.google.internal` | FCM transport with the operator's service-account JSON (`FCM_SERVICE_ACCOUNT`) and uploaded customer JSON (`POST /v1/push/credentials`) |
| Mail in | — | — | — | Inbound email to `<handle>.<name>@in.subetha.us` publishes to a topic |
| Chat transports | — | — | — | Slack (the model for Google Chat); no Google Chat |
| Android | sample app (Keystore keys, attestation); Play Integrity declined (D10) | Flutter example | — | Android SDK samples |

No site uses Workspace APIs, Pub/Sub, Vertex AI, Workload Identity Federation, Chat, Apps Script
or Gemini server-side. The only stored Google secrets are subetha's service-account JSON files.

## 4. Google capabilities considered

The survey of Google's identity, Workspace data, events, Chat, Gemini and agents, Workspace and
low-code surfaces, Google Cloud and Vertex AI, Android/Chrome/Firebase, commerce and retirements —
each with its use and phase — is in [google_capabilities.md](google_capabilities.md). Its
conclusions are built into §6–§17.

## 5. Shared with B12–B15

| Piece | Built in | Google adds |
|-------|----------|-------------|
| Operator app, audience, token handout and grant-enforcing proxy | GH1/MS1 | `googleapis.com` audience, `GoogleDO` (§6). The token store, proxy checks, route records, event queue and subscription renewal are one provider-neutral **data-platform core**, built in whichever of GH1/MS1/GO1 comes first |
| Authorization server, connector records, confidential and registered clients | AN1/OA1/MS7 | Loopback DCR clients for Gemini CLI (already AN1); registered confidential clients for Looker Studio and Apps Script (§12) |
| Site MCP servers, gateway, plugin source, MCP Apps | AN2–AN4/OA3/MS7 | A fourth build: a Gemini CLI extension (§11.1) |
| Agent keys `dbag_` | AN5 | Jules environments, AppSheet webhooks |
| Workload issuer and provider links | AN6/OA6/MS2 | `provider: "google"`, `aud` = WIF provider name, a **weekly** negative probe (Google conditions are editable CEL, §7.2) |
| Broker core | AN7/OA7/MS11 | Vertex adapter, `gemini:*` grants, a Google link as a payer for `claude:*`, keyless operator payer (§17) |
| Event routes at DBA and Standard Webhooks ingest at subetha | GH4/AN9/MS4 | Pub/Sub push at DBA; `/v1/ingest/google/<id>` at subetha (§8) |
| Identity links, `require.*`, group gates | GH2/GH7, AN10, OA10, MS3 | `require.google`, Google group gate, and a **shared SSF receiver** (new, §13.3) |
| Workload trust policies | GH3/MS10 | `google` kind for Google-signed ID tokens (§14.1) |
| Chat transport modes | MS6 (Teams) | Google Chat `webhook`, `app`, `as_me` (§10) |
| Office add-in, Excel functions, Power Platform | MS8/MS9 | Workspace add-on, Sheets functions, Apps Script, AppSheet, Looker Studio (§12) |
| Shared origins in the frame | GH (`github.io`), MS9 (`*.sharepoint.com`) | `*.googleusercontent.com` (Apps Script web apps) (§12.2) |
| Provenance statements | GH5/AN11/OA11/MS13 | Google source kinds, AI Studio and Canvas (§16) |
| Agent-browser rules | OA10 | Gemini in Chrome |
| Fakes and vectors | AN12/OA12/MS14 | Google fakes (§19) |

Changes this asks of the other plans (made in the same commit): B13 — the broker's `link` payer may
be a Google link (Claude on Vertex), Vertex moves from "later" into B16, the plugin source gains a
Gemini CLI build, and the operator workload subject is named `dba:operator:anthropic` like
`dba:operator:openai` and `dba:operator:entra`; B15 — the data-platform core and SSF receiver are
shared, Entra signals use the SSF receiver if Entra ever transmits them, and the consistency fixes
from this review.

## 6. The operator Google OAuth client (GO1)

### 6.1 Registration (ops, D35)

- One Google Cloud project `dba-google` in the operator's organization: an **External** OAuth
  consent screen in production, verified brand (`devicebasedauth.org`, privacy and terms pages
  on the domain), and one web client with redirect `https://devicebasedauth.org/google/callback`.
  Its client secret is a Worker secret (Google offers no keyless option for user OAuth); it alone
  cannot reach user data, because refresh tokens are encrypted under a separate key.
- Everything else the operator does on Google Cloud (Chat app, Pub/Sub, Vertex) runs as service
  accounts reached by **WIF from DBA's workload issuer** (`sub` = `dba:operator:google`), so no
  service-account key exists.
- **Scopes as a menu**, requested incrementally with `include_granted_scopes`: `openid email
  profile`, `drive.file`, `gmail.send`, `calendar.events`, `spreadsheets`, `documents`,
  `presentations`, `tasks`, `forms.responses.readonly`, `chat.messages.create`,
  `chat.spaces.readonly`, `meetings.space.readonly`. No restricted scope (D33).

### 6.2 Consent and account kinds

"Connect Google" on DBA runs authorization code + PKCE with `access_type=offline`, stores `{ sub,
email, hd?, kind: "personal" | "workspace", scopes }` and the encrypted refresh token in
`GoogleDO`. When a Workspace admin has restricted third-party apps, DBA says so and offers the
admin-install link (Workspace Marketplace, §12.1) or a Google link (§7). The UI shows per kind what
works: Chat and Meet events are Workspace-only; Gmail reading is link-only; personal accounts get
mail events by forwarding to subetha (§8.2).

### 6.3 Tokens

As MS1 §6.3: refresh tokens encrypted per account, never returned or logged; Google tokens leave
DBA only through §6.4 handout; DBA's DPoP-bound credentials remain what devices, jobs and agents
hold. Revoking the DBA grant revokes the Google token at `oauth2.googleapis.com/revoke` when no
other grant needs it.

### 6.4 Grants, handout and proxy

First-party audience `googleapis.com` (enforced by DBA, like `github.com` and
`graph.microsoft.com`):

| DBA action | Google scope | Resources |
|------------|--------------|-----------|
| `google:gmail:send` / `:read` | `gmail.send` / link + delegation | `mailbox:me`, `mailbox:<email>` (link) |
| `google:calendar:read` / `:write` | `calendar.events` | `calendar:<id>` |
| `google:drive:read` / `:write` | `drive.file` (link: `drive`) | `file:<id>`, `folder:<id>` (link) |
| `google:sheets:write` | `spreadsheets` | `sheet:<id>/range:<A1>` |
| `google:docs:write` / `google:slides:write` | `documents` / `presentations` | `file:<id>` |
| `google:tasks:write` | `tasks` | `tasklist:<id>` |
| `google:forms:read` | `forms.responses.readonly` | `form:<id>` |
| `google:chat:send` | `chat.messages.create` / Chat app | `space:<id>` |
| `google:directory:read` | link + delegation | `group:<id>` |

Resources use ids; names are display only. As GH1 and MS1: **handout** (`POST
/api/v1/google/token`) returns an access token only for grants without file, range or mailbox
resources (a Google token cannot be narrowed below scopes); the **proxy** (`ANY
/api/v1/google/proxy/<api>/<version>/...`, allow-listed hosts only) enforces everything else and is
the default. It backs off on 429 and `rateLimitExceeded`, refuses with 429 `google_throttled`
instead of looping, passes upload-session URIs through without the `Authorization` header after
creation, and returns Google errors as `{ error, code: "google_<status>", google: { reason,
message } }`. Both are billable (D34).

## 7. Google links (GO2)

### 7.1 Workload issuer for Google

AN6's issuer `https://devicebasedauth.org/workload` serves Google as-is if WIF accepts its ES256
keys; otherwise it uses the RS256 key added for Entra (MS2 §7.1). `aud` is always the exact
provider resource name (`//iam.googleapis.com/projects/<n>/locations/global/workloadIdentityPools/
<pool>/providers/<provider>`), so a Google token is never valid for another provider. `sub` is
DBA-generated (`dba:acct:<account>:link:<link id>`), lifetime ≤ 5 minutes, unique `jti`.

### 7.2 Links

A provider link `{ provider: "google", project_number, pool, provider_id, service_account?,
kind: "workspace" | "vertex" | "pubsub" | "fcm" (any combination), delegated_scopes?,
region, allowed operations, monthly cap }`:

1. On DBA the user creates the link; DBA shows the issuer, audience and exact subject plus a
   ready `gcloud` script and a Terraform snippet that create the pool, the provider with
   **`assertion.sub == "<subject>"`** as its attribute condition, and the least role binding
   (`roles/aiplatform.user` on the project for Vertex; a dedicated service account with
   `roles/iam.workloadIdentityUser` for Workspace; `roles/pubsub.subscriber` on named topics).
2. DBA verifies by exchanging at `sts.googleapis.com` and calling a harmless endpoint (Vertex
   models list, `iam.serviceAccounts.get`, or Pub/Sub `topics.get`).
3. **Negative probe**: a token with a fresh random subject must be refused (B14). Google conditions
   are CEL that the project owner can edit at any time, so unlike Entra's exact matching (MS2) the
   probe repeats **weekly** and before re-enabling a link that failed.
4. Siblings ask DBA (J2 service token) for a link access token; DBA mints, exchanges, caches for
   its lifetime and returns it only for operations the link allows; siblings never see the
   workload JWT. Workspace calls on a link still go through the §6.4 proxy.

### 7.3 Domain-wide delegation

For a `workspace` link a Workspace super admin grants the link's service-account client id the
listed scopes in the Admin console. DBA then signs a delegation JWT through IAM `signJwt` (with
`sub` = the target user) and exchanges it, so no key exists. Delegation covers **every user in the
domain**; DBA narrows it with grant resources (`mailbox:<email>`), the setup says so plainly, and
recommends one service account per purpose. This is the only route to Gmail reading and
`users.watch` (D33).

## 8. Google events (GO4)

### 8.1 At DBA

DBA owns the subscriptions (it holds the tokens), so deliveries land at DBA, as MS4's do:

- **Google event routes** (dashboard, `POST /api/v1/google/routes`): a source (Drive file or
  folder, Calendar, Chat space, Meet space, Form, Gmail mailbox on a delegated link, or a Pub/Sub
  subscription on a link), filters and destinations (subetha topic, cronly trigger, signed
  webhook), as GH4/MS4 routes.
- `POST /api/v1/google/push/<route>` (PUBLIC) receives Pub/Sub pushes: it checks the Google-signed
  OIDC token (`iss`, `aud` = this URL, `email` = the route's expected service account), queues the
  message in `GoogleDO` and returns 204. `POST /api/v1/google/channels` receives Drive and Calendar
  channel calls, checks `X-Goog-Channel-Token` (random per channel) and queues the same way.
- The DO alarm fetches the change through the proxy with the route owner's grant (`history.list`,
  `changes.list`, `events.list` with sync tokens, Workspace Events payloads), trims it to a J7 site
  event (`google.drive.file.updated`, `google.calendar.event.changed`, `google.chat.message.created`,
  `google.meet.transcript.ready`, `google.forms.response.created`, `google.gmail.received`, ≤ 2 KiB)
  and delivers. Deduplicate on message id (Pub/Sub is at-least-once).
- The hourly cron renews watches, channels and Workspace Events subscriptions at two-thirds of
  their lifetime and catches up from the last history id or sync token after any gap.

### 8.2 Mail without restricted scopes

Personal accounts (and Workspace users without a delegated link) create a Gmail filter that
forwards chosen mail to their subetha inbound address (`<handle>.<name>@in.subetha.us`); subetha
publishes it to the topic, and cronly triggers from the topic as from any J7 event. DBA's guide
covers Gmail's forwarding confirmation step.

### 8.3 Customer Pub/Sub into subetha

Any Pub/Sub topic in the user's project (Cloud Build, Storage, Eventarc, budget alerts) can push to
subetha's provider-neutral ingest `/v1/ingest/google/<id>`, which verifies the OIDC token against
the expected service account and audience and republishes a thin event to a topic.

## 9. The sites acting on Google (GO5)

All calls go through the §6.4 proxy with the caller's DBA grant.

- **cronly**: a typed `google` action (beside `http`, `javascript`, `github`, `ai`, `microsoft`):
  `send_gmail`, `create_event`, `append_sheet_row`, `create_doc_from_template`, `create_task`,
  `upload_drive_file`, `post_chat_message`, `google` (allow-listed request). It uses the job's
  delegated DBA credential (J6) and fails with "needs approval", "needs scope" or "needs admin"
  states.
- **subetha**: a `gmail` transport (send as the user, for people whose recipients expect their own
  address) and the `google_chat` transport (§10).
- **hashbin**: import and publish back (§16).

## 10. Google Chat (GO6)

### 10.1 subetha `google_chat` transport

| Mode | How | Accounts | Notes |
|------|-----|----------|-------|
| `webhook` | An incoming webhook URL the user creates in the space | Workspace | No app or consent; URL stored write-only; outbound only |
| `app` | The DBA Chat app (app authentication, keyless via WIF) | Workspace | Needs the app added to the space; cards; inbound messages and slash commands → topic |
| `as_me` | `chat.messages.create` through the proxy with the user's grant | Workspace | Posts as the user; mentions neutralised unless allowed |

Messages are escaped and rate-limited per space; digests are suggested for busy topics.

### 10.2 Chat app

Served by DBA's add-on backend (§12.1): slash commands `/hashbin` (find or publish), `/cronly`
(status, run now), `/subetha subscribe <topic>`; interaction events are accepted only with a valid
bearer token from `chat@system.gserviceaccount.com` for the app's audience. Buttons that approve
anything open devicebasedauth.org (B13 §7.3 rule); gates are never answered in Chat.

## 11. Gemini clients and agents (GO7)

### 11.1 Gemini CLI and Code Assist

- The shared plugin source (AN4/OA3/MS7) gains a **Gemini CLI extension** build:
  `gemini-extension.json` naming the gateway `https://devicebasedauth.org/mcp/all` as its MCP
  server, a `GEMINI.md` generated from the same `SKILL.md` files, and TOML commands (`/hashbin
  publish`, `/cronly add`, `/subetha notify`). Published at `github.com/devicebasedauth/
  gemini-extension` and listed in the gallery (D35); a test fails when the build drifts.
- Gemini CLI signs in through DBA's authorization server with DCR and a loopback redirect (AN1
  already allows loopback). The local `dba mcp` server (S13 key store) is the strongest path, as
  the MCPB extension is for Claude Desktop.
- `run-gemini-cli` in GitHub Actions uses GH3's `setup-dba` for the sites and its own WIF for
  Vertex; the docs show both in one workflow.

### 11.2 Gemini Enterprise, ADK and Agent Engine

An admin guide adds the gateway to Gemini Enterprise where custom MCP is accepted (re-check before
writing); otherwise ADK agents registered in its gallery reach the sites through `McpToolset`
against the gateway. Agent Engine agents authenticate as themselves with §14.1, so no secret sits
in the agent. An A2A Agent Card for the gateway waits until a client needs it (§20).

### 11.3 Jules

Jules environments hold a narrow `dbag_` agent key (AN5) as an environment variable, limited to
the repository's sites and a small budget, as OA5 does for Codex cloud.

## 12. Workspace surfaces and low-code (GO8, GO9)

### 12.1 Workspace add-on and link previews (GO8)

One add-on on the HTTP runtime, served by DBA at `workspace.devicebasedauth.org`:

- **Gmail**: "Notify through subetha", "Follow up with cronly" (a job from the message id; no body
  unless chosen), "Publish attachment to hashbin". **Calendar**: "Remind through subetha",
  "Schedule a cronly job at this event". **Drive, Docs, Sheets, Slides**: "Publish to hashbin" for
  the open file (provenance §16), "Keep in sync". **Chat**: the Chat app (§10.2).
- **Link previews** for hashbin and cronly URLs (smart chips) and **resource creation** from the @
  menu ("New hashbin page").
- Each request carries Google-signed ID tokens; DBA maps the user's `sub` to a linked DBA account
  (§13.1) and acts with that account's connector record "Workspace add-on" (AN1), so no site token
  is stored in Google. A user without a link gets an authorization card that opens
  devicebasedauth.org.
- Workspace Marketplace listing with admin install (D35).

### 12.2 Apps Script, Sheets, AppSheet, Looker Studio, Workspace Studio (GO9)

- **Apps Script library `DBA`**: `DBA.fetch(url, options)` exchanges `ScriptApp.getIdentityToken()`
  under a trust policy of kind `google` (§14.1) matching the script's project and the user's
  `sub`, and receives the bearer form (one audience, ≤ 5 minutes, `dba-access+jwt`, GH3 §7.2),
  since Apps Script cannot hold a non-extractable key. Apps Script web apps run on shared
  `*.googleusercontent.com` origins, which the frame treats as shared (warning on approval).
- **Sheets functions** in the add-on: `=HASHBIN_URL(alias)`, `=CRONLY_NEXT_RUN(job)` for public
  data only (custom functions run without the user's authorization).
- **AppSheet**: automation webhooks call the sites with a narrow `dbag_` key; the guide shows a
  hashbin publish and a subetha notify.
- **Looker Studio**: community connectors for DBA spend, cronly runs and subetha topic statistics,
  OAuth2 through DBA as a registered confidential client (MS7 Clients page).
- **Workspace Studio**: "Publish to hashbin", "Notify through subetha" and "Schedule with cronly"
  steps if third-party steps are supported (unverified; otherwise nothing).

## 13. Google identity on DBA (GO3)

### 13.1 Linking

"Link Google" (§6.2 flow with `openid email profile`) stores `{ sub, email, hd?, kind }`; `sub` is
the identity, email display only. One Google identity links to at most one DBA account; relinking
needs an unlink and notifies both. Clerk's Google sign-in on the four sites is a sign-in method
only; after it DBA offers "Link this account". The joined view gains `google: { kind, hd?, email
}`, readable by siblings with `dba:identity:read` (GH2).

### 13.2 In grants and gates

- `require.google: { hd, group_id? }`: holds while the linked identity's verified `hd` matches and
  it is a (transitive) member of the Cloud Identity group, checked online and by periodic
  confirmation (B7 `confirm`) from a membership cache in `GoogleDO`, read through a delegated link
  or the member's own consent. Same form as `require.github` and `require.entra`; joins them in
  the spec, vectors and three verifiers.
- **Google group gate** (B7): "any n members of group X approve", answered on DBA by linked
  identities, as GH7's team gate and MS3's Entra group gate.

### 13.3 Security signals: a shared SSF receiver

DBA registers a **Shared Signals receiver** (`POST /api/v1/ssf/google`, RFC 8417 Security Event
Tokens, provider-neutral) with Google's RISC API for the operator client. For a linked `sub`:
`sessions-revoked`, `tokens-revoked` and `account-credential-change-required` un-confirm
credentials that depend on `require.google` and drop the stored refresh token;
`account-disabled` (hijacking) revokes them and alerts the account's chosen subetha topic. Events
for unknown subjects are discarded. Workspace offboarding (suspension, group removal) comes from the
membership cache refresh and, on delegated links, Admin SDK notifications (unverified). The
receiver is built provider-neutral so other identity providers that transmit SSF/CAEP can use it.

## 14. Workloads (GO10)

### 14.1 Google workloads → the four sites

GH3's trust policies gain a `google` kind: the workload sends a Google-signed ID token with `aud`
= `https://devicebasedauth.org` plus an ephemeral P-256 public key; DBA checks the signature,
`iss` (`https://accounts.google.com`), `aud`, `exp`, the service account's **unique id** (`sub`,
never only its email) and optional claims (`google.compute_engine.project_id`, `azp`), and issues
a workload credential (`wl: { google: { sub, email, project } }`) bound to the ephemeral key.
Cloud Run, Functions, GKE, Compute Engine and Agent Engine agents use it, and Apps Script uses the
bearer form (§12.2). `setup-dba` gains a Cloud Build step later.

### 14.2 The sites → Google Cloud

Links (§7): Vertex (§17), the user's Pub/Sub topics (§8.3), and **keyless FCM** for subetha (§15.4).

## 15. Android, Chrome and Firebase (GO11)

### 15.1 Device Bound Session Credentials

Where Chrome supports DBSC, the sites' own sessions from "Sign in with devicebasedauth.org" (S2,
hashbin S25) register a DBSC session so their short-lived cookies are refreshed only by proof from
a TPM-held key. It complements DBA's device keys (which sign API calls) by protecting cookies;
Clerk sessions are left to Clerk. Behind a feature flag; browsers without DBSC keep today's cookies.

### 15.2 Digital credentials as a gate

A new gate kind `digital_credential` (B7): DBA requests chosen claims (age over 18, name, issuing
state) through the Digital Credentials API with OpenID4VP, verifies the mdoc issuer against a
pinned trust list (AAMVA's for US licences) and keeps only the verdict and issuer, never the
document. Useful for high-value grants; offline verifiers see only the confirmation.

### 15.3 Android and Chrome apps

- The Android sample signs in to DBA with Credential Manager passkeys and keeps its device key in
  StrongBox with attestation (B5); it never sells top-ups (Play policy), linking to the sites only
  where allowed.
- A **Chrome extension** (Manifest V3, Chrome Web Store): "Publish this page or selection to
  hashbin", "Watch this page with cronly", subetha notifications. Its device key is a
  non-extractable key in the extension's origin; approvals open devicebasedauth.org.
- Gemini in Chrome and other agent browsers follow B14's agent-traffic rules: sensitive actions
  are refused to them.

### 15.4 Firebase

- Firebase apps (Identity Platform) add devicebasedauth.org as an **OIDC provider**; a CI-executed
  sample shows it, and Firebase Hosting origins work with the frame (S16).
- **Keyless FCM**: subetha's customer push credentials may be a Google link of kind `fcm`
  (`roles/firebasecloudmessaging.admin` on their project) instead of an uploaded service-account
  JSON; subetha asks DBA for a link token per send batch. Uploads stay supported but are marked
  "legacy" in the console. The operator's own FCM moves to WIF too (`dba:operator:google`).

## 16. Documents and pages (GO12)

- **Import** a Drive file picked with the Picker at a fixed revision (file id + `headRevisionId`,
  never a moving path): as-is, or exported (PDF, HTML, Markdown for Docs, xlsx/csv for Sheets).
  `hashbin publish --from-google <link>`, an MCP tool and the add-on all use the proxy with the
  user's grant. Photos come through the Photos Picker. Provenance: source kind (`google.drive`,
  `google.docs|sheets|slides`, `google.photos`), file id, revision, publishing account, hash and
  DBA's signed statement (shared with GH5/AN11/MS13).
- **Keep in sync**: a `google.drive.file.updated` route (§8) re-imports and republishes under the
  same alias, notifying subscribers through subetha.
- **Living sheets**: a cronly job reads a range, renders it (optionally through the broker) and
  publishes a new version on a schedule.
- **AI Studio apps and Gemini Canvas**: an app exported from AI Studio (zip or GitHub) or a Canvas
  page is published to hashbin with source kind `google.ai_studio` or `google.gemini_canvas`, then
  enhanced with the sites (AN11 §12.2's steps: DBA frame, cronly schedules, subetha topics).
- **Back into Google**: publish a hashbin page as a Drive file (`drive.file`), embed it in Google
  Sites, or add its URL as a NotebookLM source.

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

- **link** — the user's project on Vertex AI with the link's token, billed by Google to them.
- **balance** — reserve the maximum in µ$ and call Vertex as the operator through WIF
  (`dba:operator:google`); the operator project has a budget alert and per-model quota caps.

`claude:messages` (B13) with a Google link of kind `vertex` calls Claude on Vertex
(`publishers/anthropic/models/<m>:streamRawPredict`, `anthropic_version: "vertex-2023-10-16"`),
mapping the grant's `models` to Vertex model ids; the user enables the model in Model Garden first.

### 17.2 Hygiene and Google's data rules

As AN7/OA7/MS11: no prompt or output logged; site content passed as data; tools off unless granted;
structured outputs for actions; a per-account HMAC as the end-user id. Operator-paid calls use
Vertex only (never the Developer API free tier, whose data trains Google's models). **Google user
data** (Workspace data through §6.4) may reach a model only for a user-facing feature the user
asked for, under Google's Limited Use rules: never for training, never to a provider or mode that
trains on it, disclosed in Terms/Privacy (D35).

### 17.3 Spend

The Sites page gains a "Google" row: links and their probe status, this month's proxy and event
spend, broker spend by payer and, when the link's project sends Cloud Billing budget notifications
to DBA (§8.3 path), Google's own month-to-date cost.

## 18. Order of work and IDs

| ID | Phase | Repos | Depends on |
|----|-------|-------|------------|
| GO1 | Operator OAuth client, `GoogleDO`, consent and account kinds, `googleapis.com` audience, handout and proxy on the data-platform core (§6) | DBA | **D35** (verification), D34 |
| GO2 | Google links (WIF, weekly negative probe), domain-wide delegation (§7) | DBA | AN6 |
| GO3 | Identity link, joined view, `require.google`, group gate, shared SSF receiver and RISC (§13) | DBA, siblings show it | GO1, J3 |
| GO4 | Pub/Sub push and channels, routes, renewals and catch-up, Gmail forwarding guide, subetha Google ingest (§8) | DBA, subetha | GO1 or GO2, J7 |
| GO5 | cronly `google` action, subetha `gmail` transport (§9) | cronly, subetha | GO1, J6 |
| GO6 | subetha `google_chat` transport, Chat app (§10) | subetha, DBA | GO2 for `app`; none for `webhook` |
| GO7 | Gemini CLI extension build, Code Assist, Gemini Enterprise guide, ADK sample, Jules (§11) | DBA | AN1–AN4 |
| GO8 | Workspace add-on, link previews, Marketplace (§12.1) | DBA, siblings | GO1, GO3; D35 |
| GO9 | Apps Script library, Sheets functions, AppSheet, Looker Studio, Workspace Studio (§12.2) | DBA | GO10, MS7 clients |
| GO10 | `google` trust policies (§14.1) | DBA | GH3 exchange |
| GO11 | DBSC, digital-credential gate, Android sample, Chrome extension, Firebase OIDC and keyless FCM (§15) | all four | B7, GO2 |
| GO12 | Drive/Photos import, sync, living sheets, AI Studio and Canvas, publish back (§16) | hashbin | GO1, GO4 |
| GO13 | Vertex adapter, `gemini:*` grants, Claude on Vertex, operator payer, spend row (§17) | DBA, siblings | GO2, AN7/OA7 core; D34 |
| GO14 | AI features on Gemini: cronly `ai` action provider `google`, subetha transforms, hashbin steps | cronly, subetha, hashbin | GO13 |
| GO15 | Fakes, vectors, local stack, live checks (§19) | DBA | alongside each phase |

**Start with** GO2, GO10 and GO15 (no Google registration: links and Google ID tokens work before
the operator client is verified), the `webhook` mode of GO6 and the GO7 extension build; GO1 waits
on verification (D35). Record progress in STATUS B16 here and in each sibling's STATUS or PLAN.md.

## 19. Testing and local development (GO15)

No test talks to Google. `test-utils/` gains fakes for `accounts.google.com`/`oauth2.googleapis.com`
(code, refresh, granular consent, `invalid_grant`, revoke), `sts.googleapis.com` and IAM
Credentials (WIF exchange with CEL-like conditions, `signJwt` for delegation), the Workspace APIs of
§6.4/§9/§16 with 429s, Pub/Sub push with Google-signed OIDC tokens, Drive/Calendar channels,
Workspace Events, Chat interaction events, RISC Security Event Tokens, Vertex (Gemini and
`rawPredict` for Claude) and an add-on request signer. Conformance vectors: `require.google`,
`wl.google`, SSF events, digital-credential gate results. The J9 stack runs a fake Gemini CLI
client (DCR, loopback) against every site. Live checks (owner, D35): a personal account and a
Workspace test domain, a link with Vertex and delegation, a Chat space via each mode, Gemini CLI
with the extension, the add-on, a RISC test event, DBSC in Chrome, a Wallet ID in a test issuer.

## 20. Cost and pricing (D34)

New billable operations by the floor rule (`price × 0.92 ≥ 1.5 × worst-case cost`), counts in
`OPERATIONS` and `src/cost-counts.test.js`: `google_token`, `google_proxy` (per call; large
responses per started MiB), `google_event` (per routed delivery: queue write, one fetch, one signed
event), `google_watch` (creation and renewals, charged monthly per route), `google_link_token`,
`google_exchange` (workload credential), the `gemini` broker fee and the operator-paid formula
(`ceil(1.64 × list cost) + fixed`, as cronly's prose policy), `digital_credential` checks, subetha
`google_chat` and `gmail` deliveries and `google` ingest, hashbin `google_import`. RISC events and
weekly probes are bounded operator costs (L10 monitor). Google's APIs are free to call within
quota, so prices cover Workers, DO and R2. No Google-specific surcharge.

## 21. Open decisions and later ideas

- **D34 — prices** for §20 (owner/code). Nothing billable ships before it.
- **D35 — Google registrations and terms** (ops/legal): the operator Google Cloud organization
  and projects (OAuth client, Chat app, Pub/Sub, Vertex with a budget and quotas); brand and
  sensitive-scope verification (demo video, scope justifications); RISC receiver registration;
  Workspace Marketplace (add-on, Chat app), Chrome Web Store and Gemini CLI gallery listings;
  Android developer verification for the sample apps; Terms/Privacy on all four sites for Google
  identity links (`sub`, email, `hd`), encrypted refresh tokens, membership caches, Workspace data
  through the proxy under the Google API Services User Data Policy (Limited Use), digital-
  credential verdicts and Google as a subprocessor for Vertex calls (L11).
- **Restricted scopes and CASA**: reopen if customers ask for Gmail reading or whole-Drive access
  without a Google link.
- **Preview and unverified exposure.** Gemini Enterprise MCP, Workspace Studio steps, Chat for
  personal accounts, DBSC, WIF's ES256 support and Admin SDK offboarding signals each sit behind a
  flag with a fallback (ADK agents, plain add-on actions, webhook mode, plain cookies, RS256,
  membership refresh).
- Later: an A2A Agent Card for the gateway; AP2 intent mandates backed by DBA grants; DBA as a
  Workspace SSO identity provider (check SSO profile support for a custom OIDC IdP); Workspace
  client-side encryption with DBA-gated key access; Model Armor screening; BigQuery and Cloud
  Storage exports; YouTube publishing from cronly; a geofence picker for `where.areas`; Gemini Live
  through the frame once Vertex offers browser-safe ephemeral tokens.
