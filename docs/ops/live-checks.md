# Live checks for vendor integrations and the interactive docs

Owner runbook (task B17 VX14). Everything here is built and passes against the fakes in
`test-utils/fakes/`, but the vendor's half was never exercised. Each check says what it needs, what
to do, what you should see, and which open question it settles. Record the outcome (date, result,
anything surprising) in §9 of `todo/vendor_integrations.md` and fix the affected code or spec
before marking the item done.

Pairing, moving and signing in on a real iPhone and Mac have a list of their own:
[device-checks.md](device-checks.md).

Use a separate test account with a small balance, never a customer's. Revoke what you create when
you finish (Provider links: Delete; Credentials: Revoke; delete trust policies).

## 1. Runnable now

These routes are not priced by D37, so they work in production today.

### 1.1 Claude connects to devicebasedauth.org's MCP server (AN1, S12)

- **Do:** in Claude Code, `claude mcp add --transport http dba https://devicebasedauth.org/mcp`,
  then `/mcp` and authenticate; in claude.ai (a test Team organization), add a custom connector
  with the same URL.
- **Expect:** Claude finds the authorization server from the 401's `resource_metadata`, registers
  (CIMD for claude.ai; DCR or loopback redirect for Claude Code), shows DBA's consent page, and
  lists DBA's tools. The connector appears under Credentials as one record, and revoking it there
  ends the session within the token's hour.
- **Settles:** S12 (no live client check yet), CIMD and callback handling for Claude's real
  clients.

- **Also:** connect with a narrow scope (only `account:read`), then ask for something needing more
  (revoke a credential through `/mcp`, run a cronly job through `/mcp/all`). **Expect:** the 403
  step-up challenge sends you back to consent for just the missing scope. **Settles:** which
  clients handle MCP step-up; one that treats the 403 as a broken connection needs the old tool
  error back for it (by known client).

- **Also (ChatGPT):** connect ChatGPT to `/mcp` and watch the token request in the Worker logs.
  **Settles:** whether ChatGPT sends a `private_key_jwt` assertion (its refresh token is then bound
  to its key) and which `aud` it uses; a refusal of a real ChatGPT assertion is a blocking bug.

### 1.2 Agent browsers and sensitive actions (VX13, OA §13.3, GO §15.3)

- **Do:** with ChatGPT agent, sign in to the dashboard (you type the password yourself) and ask it
  to (a) read the Credentials page, (b) create an API key, (c) start a $5 top-up on tally's
  statement page (tally.devicebasedauth.org; money moved there, tally STATUS B7). Repeat with
  Google's agent browser.
- **Expect:** (a) works; (b) fails with "do it yourself on your own device" (403
  `agent_not_allowed`); (c) opens Stripe checkout and the response's `agent_topups` names
  "ChatGPT agent"; tally's statement page then warns about it, and once paid the top-up's memo
  reads "started by ChatGPT agent". Past $50 in a day tally answers `403 agent_topup_cap`. Every
  DBA audit row from the session shows `via`.
- **Settles:** whether ChatGPT's browser signs the page's own `fetch()` calls (if (b) succeeds,
  only navigations are signed and the sensitive-action rule needs another signal), and whether
  Google's agent really identifies as `https://agent.bot.goog` (if the audit row says "an agent
  browser" instead of "Google agent", update `KNOWN_AGENTS` in `packages/verify/src/web-bot-auth.js`).
  To capture the headers, add a temporary log of `Signature-Agent` and `Signature-Input` (never
  `Cookie` or `Authorization`) and remove it afterwards.

### 1.3 The approval frame inside vendor surfaces (VX13)

- **Do:** load a page that embeds the frame (`frontend/frame/v1.2/`) from a Claude artifact, a
  ChatGPT app, a SharePoint page and an Apps Script HTML page.
- **Expect:** on SharePoint and Apps Script the approval page warns about a shared origin. In
  Claude and ChatGPT either the frame loads or the sandbox blocks it; approvals always open on
  devicebasedauth.org.
- **Settles:** whether Claude's and ChatGPT's sandbox hosts belong in `SHARED_ORIGIN_SUFFIXES`.

### 1.4 Registered clients in Microsoft and Google products (VX6; MS §10.1, GO §11–§12)

- **Do:** on the dashboard's API keys page, register a client for each product under Registered
  clients and paste its id, secret and endpoints into the product: a Teams Developer Portal OAuth
  client registration, a Copilot Studio agent's MCP tool in manual mode, a Power Platform custom
  connector (OAuth 2.0 generic provider), a Gemini Enterprise custom connector and a Looker Studio
  community connector (Apps Script OAuth2 library). Connect each to `/mcp/all` or one site's `/mcp`.
- **Expect:** the consent screen names the client; the product receives a code at the preset's
  redirect, redeems it with the secret (body or Basic, as chosen) and PKCE, and refreshes.
- **Settles:** every redirect in `src/auth/client-presets.js` is marked `verified: false`; mark
  each one that works, fix any that differ (Power Platform's per-connector redirect form, Copilot
  Studio's), and find whether each product sends PKCE and `resource` (DBA requires PKCE).
- **Power Platform connectors:** `pac connector create --api-definition-file
  packages/plugin/dist/power-platform/gateway/apiDefinition.swagger.json --api-properties-file
  …/apiProperties.json` (or import the definition in the maker portal), copy the redirect it
  shows, register a client with preset Power Platform, that redirect and **Connects to** the
  gateway, put the client id and secret on the connector's Security tab, then create a connection
  and add the connector's MCP tool to a Copilot Studio agent. **Expect:** consent names the
  gateway though Power Platform sends no `resource`; tools list. **Settles:** whether the
  definitions import as they are (`x-ms-agentic-protocol`, the generic `oauth2` provider) and
  whether the generic provider sends PKCE: if it does not, these connectors cannot sign in until
  DBA decides whether confidential clients may skip it.

## 2. With D37 settled

The owner settled the D37 family prices on 2026-12-01, so every D37-priced route is on in
production (`DBA_PROVIDER_FLAGS` `{"d37_prices":false}` turns them all off). These checks can run
now.

### 2.1 Google Cloud link with Vertex AI (VX2, VX10; GO2, GO13)

- **Do:** on the dashboard's Provider links page, create a Google Cloud link with the project
  number, a new pool and provider id, a service account, the project id and a region (e.g.
  `us-central1`), kinds `vertex`. Paste its `gcloud` snippet in Cloud Shell, then Verify.
- **Expect:** Verify turns the link `live` (the negative probe was refused) and sets a next check
  a week out. Then `POST /api/v1/gemini/generate` with
  `{"model":"gemini-2.5-flash","contents":[{"role":"user","parts":[{"text":"hi"}]}],"generationConfig":{"maxOutputTokens":50}}`
  and `POST /api/v1/claude/messages` with a Claude model enabled in Model Garden both answer, and
  the link's month spend counts both calls.
- **Then:** widen the provider's attribute condition to accept any subject and wait for the weekly
  probe (or Verify again): the link must turn `refused` and you get a push notice.

### 2.1a Google workspace link by domain-wide delegation (VX2; GO2 §7.3)

- **Do:** in a test Workspace domain, create a dedicated service account, then a Google Cloud
  link with kinds `workspace`, that service account, the domain and
  `https://www.googleapis.com/auth/gmail.metadata`. Paste its `gcloud` lines (Token Creator for the
  link's principal), and have a super admin add the printed client id with exactly that scope
  under Domain-wide delegation (Google says changes may take up to 24 hours). Verify.
- **Expect:** Verify turns it `live` from IAM signing a short JWT (no impersonation call), and
  `POST /api/v1/links/<id>/token` with `operation: "workspace"` answers 403
  `operation_not_handed_out`. The first feature that uses it (the Gmail watch, 2.1b)
  proves the delegation: confirm Google's token endpoint accepts an IAM-signed assertion for a
  user in the domain, refuses one for a scope the admin did not grant (`unauthorized_client`,
  shown as 403 `delegation_refused`), and that Gmail's API, not just the token endpoint, refuses
  a user outside the domain.

### 2.1b Gmail watch on a workspace link (VX4; GO4 §8.1)

- **Do:** create the 2.1a link with `target.gmail_topic` (and `project_id`), paste the extra
  `gcloud` lines (topic, publisher grant to `gmail-api-push@system.gserviceaccount.com`, push
  subscription to `/api/v1/google/push/<link id>` authenticated as the link's service account;
  for a project made before 2021-04-08, also grant the Pub/Sub service agent Token Creator on that
  account). Then `POST /api/v1/google/routes` with `link_id`, `source.resource:
  "mailbox:<user>"`, events `["gmail.message.added"]` and a webhook. Send the user a mail.
- **Expect:** `users.watch` succeeds (an organization policy restricting domains may block the
  publisher grant: say so in the guide), the push arrives with a token whose `email` is the
  service account and `aud` the push URL, and one event carries the message's id, thread,
  labels, From, Subject and Date but no body. Confirm `history.list` with `labelId=INBOX` and
  `gmail.metadata` lists the addition, that a stale history id answers 404 (one `resync` event),
  that the daily renewal returns a new expiry, and that deleting the last route on the mailbox
  calls `users.stop`.

### 2.1c Google Directory sync on a workspace link (VX7 G6; GO §13.2)

- **Do:** turn on `google_directory`. Give the 2.1a link `admin.directory.group.readonly` and
  `admin.directory.customer.readonly` (the super admin adds both to the delegation), give an admin
  user the Groups Reader role, then `PUT /api/v1/google/directory/<link id>` with that `admin` and
  a group holding a nested group and an outside member. Link your Google identity, wait for the
  run, and create a `group` gate on `{ provider: "google", org: <customer id>, group: <group id> }`.
- **Expect:** `customers/my_customer` answers the `C…` id, `groups.get` resolves the email to an
  id matching `^[0-9a-z]{6,40}$`, and `members.list` with `includeDerivedMembership=true` lists the
  nested group's users as `type: USER` with `status`. Confirm that a member's Directory `id`
  equals the `sub` Google sign-in gives the same user (the roster is keyed by it), what `status`
  an outside member shows, that removing someone shows on the next run as a lost membership, and
  that a user without Groups Reader is refused (403 `directory_refused`).

### 2.2 Azure link with Foundry (VX2, VX10; MS2, MS11)

- **Do:** create a Microsoft Azure link with the tenant and app (client) ids and your Foundry
  resource name, kinds `foundry`; add the federated credential from the snippet; Verify.
- **Expect:** `live`. `POST /api/v1/openai/responses` with your Azure OpenAI deployment name as
  `model` answers; so does `POST /api/v1/claude/messages` with a Claude deployment. Then a
  background response: `"background": true`, poll `GET /api/v1/openai/responses/<id>` until
  `completed`, then `DELETE` it.
- **Settles:** the `foundry` token scope `https://ai.azure.com/.default` (MS §16.1, unverified),
  and that Azure OpenAI's v1 API accepts background responses with `store: true`.

### 2.2a Entra group sync on an Azure graph link (VX7 G6; MS2, MS §12.3)

- **Do:** turn on `entra_directory`. Create an Azure link of kind `graph` and verify it; give its
  app the `GroupMember.Read.All` application permission with admin consent. `PUT
  /api/v1/microsoft/directory/<link id>` with `{ "groups": [<group object id>] }` for a group
  holding a nested group, a guest and a disabled user. Link your Entra identity, wait for the run,
  and create a `group` gate on `{ provider: "entra", org: <tenant id>, group: <group id> }`.
- **Expect:** `groups/<id>` answers the group, and
  `groups/<id>/transitiveMembers/microsoft.graph.user?$select=id,accountEnabled,userType&$top=200`
  lists the nested group's users. Confirm that `accountEnabled` and `userType` come back with
  `GroupMember.Read.All` alone (if not, `User.Read.All` is needed too and the setup must say so),
  that the disabled user is written out, the guest is skipped, removing someone shows on the next
  run as a lost membership, and an app without the permission is refused (403
  `directory_refused`).

### 2.3 Anthropic and OpenAI workload links (VX2; AN6, OA6)

- **Needs:** admin of an organization at the vendor. The links are on in production since 2026-12-27
  (`anthropic_wif`, `openai_wif`).
- **Do (Anthropic):** create the link with the organization id; in the Claude Console's workload
  identity page choose Connect workload, Custom OIDC, and enter what the link's card shows; put the
  rule's id (`fdrl_…`) in the card and press Save and verify.
- **Do (OpenAI):** in the dashboard make an OIDC workload identity provider for DBA's issuer and a
  service account; create the link with their ids; map the subject its card shows to the service
  account; Verify.
- **Then:** call `/claude/messages` or `/openai/responses` (OpenAI: once in the background too).
- **Expect:** as 2.1, including the refused probe for a widened rule (Anthropic: a subject ending in
  `*`). A refusal at Anthropic is always the same 401; the Console's authentication history says why.
- **Settles:** whether OpenAI takes RS256 from a custom issuer, which it does not document.

### 2.3b Cloudflare through an OIDC broker (`^oidc-broker-links`)

- **Needs:** a cloudflare-sts broker deployed in the owner's Cloudflare account, with a `deploy`
  profile whose policy is a single read-only permission (Account Settings Read is enough), then
  the `oidc_broker_links` flag (`PROVIDER_FLAGS`).
- **Do:** on the dashboard's Provider links page, create an "OIDC broker (cloudflare-sts)" link
  with the broker's URL and `scope: deploy`; paste its `config` snippet into the broker's
  `config.toml` (and `provider = "org.devicebasedauth"` on the profile) and its `policy` snippet
  into `policy.cedar`; deploy the broker; Verify; then `POST /api/v1/links/<id>/token` with
  `operation: "token"` and call `GET https://api.cloudflare.com/client/v4/accounts/<account>/tokens/verify`
  with the token.
- **Expect:** the broker picks the RSA key from DBA's workload JWKS by `kid` (it also lists an
  EC key), the link goes live and the token verifies as `active`; the broker's audit shows the
  link's subject. Widen the Cedar `context.sub` condition to `like "dba:*"` and Verify again:
  the link is refused (`rule_too_broad`). The minted token lapses at the profile's `ttl`.
- **Settles:** whether the flag can default on, and the broker's real error shapes.

### 2.3a Operator-paid media (VX10 `balance`)

- **Needs:** the `operator_payers` flag with DBA's own Anthropic, OpenAI and Google organizations
  (D26, D29, D35).
- **Do:** with `payer: "balance"`, send a base64 PNG and a base64 PDF to `/claude/messages`, a PNG
  `data:` URL to `/openai/responses` and a PDF `inlineData` part to `/gemini/generate`.
- **Expect:** each answers with `DBA-Cost-Microdollars` = fee + `operator_media` + tokens; the
  counting endpoints (`messages/count_tokens`, `responses/input_tokens`, `:countTokens`) accept the
  members DBA sends and answer `input_tokens` / `totalTokens`; the reported usage stays at or below
  the count plus 4096. A corrupt image answers 400 `media_refused`, free.

### 2.4 GitHub Actions without a stored secret (VX5, VX12; GH3, GH5)

- **Do:** create a trust policy for a test repository (`POST /api/v1/workload/trust-policies`
  with `kind: "github"`, a `match` on its `repository_id`, `repository_owner_id` and `ref`,
  `aud: ["hashbin.org"]` and a hashbin grant, as in `src/provenance.test.js`), then in a workflow with
  `permissions: id-token: write` run `curtcox/dba-actions/setup-dba` with that `policy` and call
  `POST /api/v1/provenance` with `{"site":"hashbin.org","content":{"sha256":"…"}}` using the
  credential (`dba` CLI, DPoP).
- **Expect:** a `github.actions` statement with `asserted_by: "workload"` whose `repository`,
  `sha` and `run_id` match the run; `verifyProvenance` accepts it. Re-running the exchange with
  the same OIDC token is refused (`token_replayed`). Also try `bearer: "true"`.
- **Settles:** the live `setup-dba` run (B17 "not yet run live") and GH5's Actions path.

### 2.5 Claude's Enterprise Managed Auth and the gateway (VX6, VX8; AN3, AN10)

- **Do:** register a test organization's EMA issuer: press **Connect** in Claude's auto-connect
  setup of a registered site's connector, then of a built-in one (or paste its Issuer URL under
  **Trusted sign-in issuers** on the Account page), and press **Test connection** there. Then connect Claude to
  `https://devicebasedauth.org/mcp/all`, and call one tool on each site.
- **Expect:** the setup's consent page says "Trust this Claude organization" and connects nothing;
  the Account page then lists that organization alone, and its notice opens there;
  one consent covers hashbin, cronly and subetha; each call costs `gateway_call`; an
  ID-JAG from the issuer gets a 15-minute connector token without a consent screen.
- **Also:** `dba claude vault add --vault vlt_…` for a Managed Agents vault, then a session with
  that vault and the gateway in the agent's `mcp_servers`, left idle past the hour so Anthropic
  refreshes. **Settles:** that Anthropic's refresh sends `resource` (DBA needs it) and keeps the
  rotated refresh token.

### 2.6 Apps Script workload exchange (VX5; GO9)

- **Needs:** a test Apps Script project with `openid` and
  `https://www.googleapis.com/auth/script.external_request` in its manifest. Google's
  [Cloud Run guide](https://developers.google.com/apps-script/guides/services/cloud-run) explains
  how to read the client id (`aud`); use the same ID token's immutable `sub`, never its email.
  Enable `google_apps_script_workloads` in `DBA_PROVIDER_FLAGS` for the check; turn it off again
  if anything differs from these expectations. No operator Google app is needed.
- **Do:** create a `google` trust policy with `match: { apps_script_client_id, subject }`, one
  site's audience, narrow grants and `bearer_allowed: true`. Exchange `ScriptApp.getIdentityToken()`
  at `/api/v1/workload/token`, using the RFC 8693 fields and `requested_token_type` for an access
  token (spec/credential.md §6c). Call that site with the returned bearer token; keep the token
  only until its expiry. Exchange the same Google token again, then try as another user and from
  another script. Delete the policy when finished.
  Use [the library setup](../../packages/apps-script/README.md) and
  [notification example](../samples/apps-script.js) to check `DBA.fetch` on Google as well: two
  calls within five minutes must reuse one DBA token and charge one exchange. Repeat after five
  minutes and inspect whether Google supplies a fresh ID token. Confirm the user-property store
  and caller-script cache boundary with two scripts and two effective users. Library publication
  (a versioned script id) follows this check; it has only run in the CI service shim so far.
- **Expect:** one `workload_exchange` fee, a token for just the selected site lasting ≤ 300 s,
  and `wl.google` naming the client and user. The replay is 409 `token_replayed`; wrong users and
  clients are refused without charge. Deleting the policy revokes its bearer record.
- **Settles:** Google's actual `aud`/`azp` shape and reuse of ID tokens; a repeated Google token
  must reuse the cached DBA token, never cause repeated paid exchanges. An unchanged Google token
  after DBA-token expiry answers `google_token_reused` locally; this is a limitation for frequent
  triggers, not a retry instruction. Decide whether that behavior is adequate before making the
  flag default on. This is workload delegation from a policy, separate from add-on connector exchange.

## 3. Owner-only and later

### Google Chat app mode and keyless FCM (GO6 §10.1, GO11 §15.4)

- **Chat app** (`google_chat_app`): in the operator project, give the Chat app's service account
  a workload identity pool provider whose condition is `assertion.sub == "dba:operator:google"`
  and Token Creator for that principal; set `GOOGLE_CHAT_APP` to
  `{"project_number","pool_id","provider_id","service_account"}`. Add the app to a test space, run
  `/subetha subscribe <topic>` there as a linked account, then make a subetha.us
  `google_chat_app` endpoint for that space and publish to the topic. Expect the message posted as
  the app (a token with `chat.bot`, no key), one `provider_proxy` charge, and, after removing the
  app from the space, 409 `chat_app_not_in_space` with the binding gone. Confirm that Chat apps
  built as Workspace add-ons may post asynchronously with app authentication.
  Inbound: with DBA events on for `google.event`, @mention the app with a message in the bound
  space. Expect "Sent to your subetha.us events topic", one `provider_event` charge and a
  `chat.message` event on the events topic; a message from another member gets the owner-only
  reply and is not forwarded.
- **Keyless FCM**: make a Google link of kind `fcm` (`roles/firebasecloudmessaging.admin`), add a
  subetha.us push credential with `dba_link` and approve it, then push to a test device. Expect
  FCM to accept the federated (impersonated service account) token, one `link_token` charge per
  hour of sends, and 402 `credential_budget_reached` once the approved monthly limit is spent.

### Plugin validation before listing (VX8)

`npm run package:plugins` prepares the common review handoff, five positive and three negative
cases, per-host ZIPs and SHA-256 inventory under `build-reports/plugins/<version>/`. CI uploads
the same bundle as `plugin-review-<commit>` after the native-host checks; choose a run whose
other required jobs passed too. Follow [the reviewer checklist](../../packages/plugin/review/README.md)
for account funding, fixtures, live results, video and cleanup. `results.json` starts with every
host outcome `not_run`; packaging and CI do not create reviewer accounts or claim live validation.

The OpenAI plugin/MCP schemas run offline in `npm test`. After regenerating the builds, run
`claude plugin validate packages/plugin/dist/claude --strict --json` and inspect both `success`
and `directory.findings` (directory warnings can exist even when `success` is true). The
2026-12-02 check with Claude Code 2.1.326 has no findings. Repeat with the version used to submit.
The Microsoft manifests also pass their pinned official schemas in `npm test`. Native host checks
run in CI as `npm run test:plugin-hosts`: Claude strict validation, Gemini CLI 0.72.0
installation/discovery and Agents Toolkit 1.1.19 local manifest validation, in disposable profiles
without model calls. The Microsoft check follows the agent and action references and refuses an
invalid MCP action or skill metadata. The declarative agent packages five shared skills through
`agent_skills` (schema 1.9); exercise each after OAuth registration. It does not run the
authenticated Partner Center package rules or test cases
(`atk validate --package-file … --validate-method validation-rules`, then `test-cases`); those
and every host's live OAuth and tool calls (including Antigravity) still need to pass before
publication. See `packages/plugin/README.md` for the builds.

### Watch routes on Graph and Google (VX4(a); MS4, GO4)

Once the operator Entra app (D32) or Google client (D35) is live and its flag is on, create a
`me/messages` route and a `calendar:primary` route against a test mailbox and calendar. Expect
Graph's validation echo to succeed at creation, a delivery within seconds of a new message or
event, `X-Goog-Resource-State: sync` ignored, and (at two-thirds of the lifetime) a Graph PATCH or
a new Google channel with the old one stopped and one `provider_watch` charge. Check that Graph
accepts the base64url installation segment in the notification URL, how quickly it sends
`reauthorizationRequired`, and that a Drive file channel really lasts a day. Delete both routes
and confirm the subscription and channel are gone at the vendor.

Forms through Pub/Sub (`google_pubsub_sources`): create the operator topic, grant
`forms-notifications@system.gserviceaccount.com` the Publisher role on it, and add a push
subscription to `https://devicebasedauth.org/api/v1/google/push` with authentication by the
service account in `GOOGLE_PUBSUB_PUSH_ACCOUNT` (audience left as the URL). Set
`GOOGLE_PUBSUB_TOPIC`, create a `form:<id>` route on a test form and submit a response. Expect one
`response` event, a 401 for a push without the token, and Google's watch id accepted as DBA chose
it (`g<sub>-<12 letters or digits>`); after five days, the same watch renewed.

Chat and Meet spaces through the same topic (Workspace Events API, `watch-google-events.js`): grant
`chat-api-push@system.gserviceaccount.com` and `meet-api-event-push@system.gserviceaccount.com` the
Publisher role on the topic, which must be in the operator OAuth client's own Cloud project. Create
a `space:<id>` route (events `chat.message.created`) and a `meet:<id>` route (`*`) with an account
that consented to `chat.messages.readonly` and `meetings.space.readonly`, post a message and hold a
short recorded meeting. Expect one event per change naming only the message or transcript, and
check these assumptions taken from Google's guides, not yet seen: the create call answers a done
operation whose `response` is the Subscription (otherwise DBA reads the operation once), PATCH
`?updateMask=ttl` with `ttl: "0s"` gives the full seven days, CloudEvent attributes arrive as
`ce-*` Pub/Sub attributes (lifecycle events too), and the event type strings match Google's
(their own pages disagree on some). Suspend one (remove the Publisher grant, then restore it) and
expect a new subscription at the next renewal at the latest. Also confirm whether
Google's verification (D35) treats `chat.messages.readonly` as a restricted scope.

Then the alarm's reads (`watch-sync.js`): a new message's event carries its subject and sender in
`data.item`; a `drives/<id>/root` route and a `sites/<s>/lists/<l>` route deliver one event per
changed file or list item (Graph sends notifications for the drive, not the file), several quick
edits coalescing into one delta listing; a Calendar route delivers the changed event itself from
its sync token. Check that Graph accepts `token=latest` on both delta kinds, how long a delta link
and a Calendar sync token live before 410 (expect one `resync` event), and that a large real
calendar gets a sync token within four pages of 2,500 (otherwise the route stays thin, shown as
`watch.sync_unavailable`).

### Linking Google and GitHub accounts through the sign-in (`^link-buttons`)

Runnable now, on the Account page in production. Signed in with Google, press **Link Google**: the
account is linked at once, with no sign-in window. In a browser that is a device of the account,
confirm it is you, press **Link GitHub** and sign in with GitHub in the window. Expect: the GitHub
login appears under Linked accounts, the browser is still a device of the same account, and the
list of sign-ins that open the account has not grown. **Settles:** that Clerk's
`external_accounts[].provider_user_id` is Google's `sub` and GitHub's numeric user id
(`https://api.github.com/users/<login>` shows the latter).

### Linking vendor accounts (VX7; GH2, MS3, GO3)

Register `https://devicebasedauth.org/app.html` (and any other DBA page a client will pass as
`redirect_uri`) as a callback on the GitHub App's OAuth settings, as a Web redirect URI on the
operator Entra app, and as an authorized redirect URI on the operator Google client. With each
vendor's flag on, `POST /api/v1/identities/link { provider }`, open the `authorize_url`, sign in,
and post the `state` and `code` from the return page to `/api/v1/identities/link/finish`. Expect:
GitHub accepts PKCE and `DELETE /applications/<client>/token` deletes the token afterwards; the
Entra ID token's `iss` names the tenant (`…/<tid>/v2.0`) for work and personal accounts (personal
tid `9188040d-…`) and carries `oid`; Google's userinfo gives `sub` and `email_verified`, and the
token is revoked. Posting the same `state` again answers 400 `invalid_state`.

### Installing the GitHub App from the dashboard (GH1, VX3)

Set the App's **Setup URL** to `https://devicebasedauth.org/app.html` with "Redirect on update" on,
and keep "Request user authorization (OAuth) during installation" on (its callback is the same
page, registered above). On the dashboard's GitHub page, Install, choose a test account and
repositories, and come back. Expect: the address returns with `installation_id`, `setup_action`,
`code` and the page's own `state` (if GitHub drops `state` on this path, the page refuses the
return and this flow needs another way to bind it); the installation appears with its permissions
and repositories; Revoke handed-out tokens answers a count; Disconnect removes it. An organisation
install that needs owner approval comes back with `setup_action=request` and no code.

### GitHub membership reconcile (VX7 G6; GH7)

With `github_app` live and `github_directory` on, install the App on a test organisation with
Members (read), connect it, and `PUT /api/v1/github/directory/<installation id>` with
`{ "groups": ["<team slug>"] }` for a team with a child team. Expect: a `members: read`
installation token is minted; `GET /app/installations/<id>` answers the organisation's id and
login; `GET /orgs/<login>/members?role=admin` and `?role=all` page by `Link: rel="next"` and list
owners and members (outside collaborators not included); `GET /orgs/<login>/teams/<slug>/members`
includes the child team's members. Confirm that a removed member who missed their webhook (turn
the App's webhook off for the change) is written out on the next run, that renaming the team keeps
the sync reading it, and that an installation without Members (read) is refused (403
`directory_refused`).

### Imports with proxy-asserted provenance (VX12; GH5, MS13, GO12)

With each operator app live, call `POST /api/v1/<vendor>/import` for hashbin.org: a GitHub file by
`ref` (expect the statement's `sha` to be the branch's head commit and the bytes to match `git show`),
a file over 1 MiB (read from its blob), a OneDrive or SharePoint item (check that Graph's
`/content` redirect lands on a host in `GRAPH_DOWNLOAD` in `imports.js`, and that `eTag` is stable
between the two metadata reads when nothing changes), a Drive file and a Google Doc exported as
Markdown (check that `version` changes with every edit and is stable otherwise), and one Excel
worksheet as CSV (`format: "csv"`, `worksheet`; check that the workbook API's sessionless
`usedRange(valuesOnly=true)` read leaves the `eTag` unchanged, and that names with spaces and
parentheses resolve). Edit a file while
importing a large one to see `import_source_changed`. `verifyProvenance` accepts every statement.

These need operator registrations or the sibling repos first: GitHub App (D23), Microsoft
publisher verification (D32), Google OAuth verification and CASA (D35), Linked billing (D26),
listings in each vendor's directory, Teams and Chat apps, RISC streams, Copilot and Gemini
Enterprise agents, DBSC and digital IDs. Each vendor plan's live-check paragraph lists them:
[Anthropic §14](../../todo/anthropic_integration.md), [OpenAI §15](../../todo/openai_integration.md),
[Microsoft §18](../../todo/microsoft_integration.md), [Google §19](../../todo/google_integration.md).

## 4. Interactive docs (task B18 DX11)

Record the outcome in §13 of [todo/interactive_docs.md](../../todo/interactive_docs.md).

### 4.1 Run the published examples with a real account

Needs the runner turned on ([docs-runner.md](docs-runner.md)). With a test account holding about
$1, open each runnable example from https://devicebasedauth.org/docs/examples/ (and, once DX6–DX8
land, one example on hashbin.org, cronly.org and subetha.us and one interop recipe). For each:
press Preview first (nothing is charged), then Run on production. Expect: one approval for the
runner (24 hours, only the example's actions); reads are charged as they run, and every
other paid call shows its price and waits;
the totals match the transcript's `spent_microdollars` within the example's `cost`; the
dashboard's activity shows the same calls under the "docs-runner" app. Then press End session and
check on the dashboard that the runner's credentials are revoked, and remove anything the
"Created by this run" panel listed. Send one problem report from a run you stop on purpose and
read it back with `GET /api/v1/docs/feedback` as the operator.

### 4.2 Agents read the docs

In an MCP client connected to https://devicebasedauth.org/mcp, call `docs_search` with an error
code (`insufficient_balance`), a path (`POST /api/v1/token`) and a phrase ("dpop proof"); each
should answer the matching entry first with a devicebasedauth.org URL, and the balance should not
change. List prompts and get `example_quote_and_token`: it should describe the steps and send the
reader to the runner rather than call the API itself. Fetch https://devicebasedauth.org/llms-docs.txt
and check that it lists every concept and example shown at /docs/concepts/ and /docs/examples/,
and that https://devicebasedauth.org/llms-docs-index.txt lists every entry.
Compare the numbers on https://devicebasedauth.org/docs/coverage.html with the last build's
`frontend/docs/coverage.json`.
