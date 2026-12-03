# Vendor integrations: progress log

Progress on [vendor_integrations.md](vendor_integrations.md) (STATUS B17), newest last, with the
decisions made while building (change them there if they turn out wrong).

Earlier entries: [2026-11-29](vendor_integrations_progress_2026-11-29.md) (wave 0 and start of wave 1), [2026-11-30](vendor_integrations_progress_2026-11-30.md) (wave 1 in DBA), [2026-12-01](vendor_integrations_progress_2026-12-01.md) (wave-0 proof, D37, link caps/events, VX10 site features), [2026-12-02, first part](vendor_integrations_progress_2026-12-02.md) (plugins, broker limits, workload trust, MCP).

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
- **VX12 publish back (2026-12-02, hashbin `f5904d2`).** A hashbin import source may also name
  `publish` resources, which add write grants (`github:statuses:write` +
  `github:deployments:write`, `ms:files:write`, `google:drive:write` on existing files);
  `POST /api/imports/<vendor>/publish-back` (1¢) makes a commit status or a Deployment with a
  successful status linking to the content, uploads it to a drive path, or writes it as a new
  revision of a Drive file, all through the DBA proxy. Creating new Drive files is left out (the
  proxy cannot see a multipart body's parents to check a `folder:` grant). Not run against live
  vendors. **Next:** living documents.
- **VX12 living documents (2026-12-02, hashbin `d9f90fd`, cronly `cc59554`).** A hashbin living
  document is a text template whose front matter `prompt` a model follows to rewrite it from a
  data file read through an import source (a GitHub file at a ref, a OneDrive/SharePoint item, a
  Drive file, a Sheet as CSV; text, ≤256 KiB). The model call goes through DBA's broker with the
  account's publish-step credential (its model and monthly budget); template and data are sent as
  data. `POST /api/living/:id/run` (`content:write`, 1¢ + 1¢ with data + the upload) publishes the
  new version, repoints a personal alias, and refuses overlapping runs. hashbin's create answer
  carries a cronly job: a plain `http` action with `{{dba.hashbin.org}}` and job access
  `hashbin:content:write`, so cronly needed docs only. The upload's `content.published` site event
  now names the alias (`data.alias`, also for syncs), which is the subetha notice. Excel workbooks
  are not read as data (`.xlsx` bytes). Nothing run against live vendors. **Next:** VX12 leftovers
  (Gists over 1 MiB, new Drive files on publish back), enhance (`hashbin enhance --check`).
- **VX12 leftovers (2026-12-02).** Gist files GitHub truncates (over 1 MiB) are now read from their
  `raw_url` (`gist.githubusercontent.com/<owner>/<gist_id>/raw/<blob sha>/<file>`, checked; no
  token, no redirects; one more proxy call) instead of answering 413. The Google proxy routes
  `POST upload/drive/v3/files?uploadType=multipart` (`google:drive:write`, `folder:<id>`): the
  proxy parses the `multipart/related` body strictly (`src/providers/platform/multipart.js`: no
  preamble, CRLF, exactly two parts, a JSON first part with only `name`, `mimeType`, `parents`
  (exactly one) and `description`), so the proxy and Google read the same parent. hashbin's publish
  back uses it for `{ folder_id, name }` targets. Not run against live vendors.
- **Excel data (2026-12-02).** `POST /api/v1/microsoft/import` takes `format: "csv"` with
  `worksheet` for an `.xlsx` item: it reads the sheet's `usedRange(valuesOnly=true)` through Graph's
  workbook API (sessionless, `ms:files:read` on the drive, at most 256 KiB of JSON) between the two
  `eTag` reads and answers RFC 4180 CSV (`text/csv`). The `microsoft.excel` provenance kind gains an
  optional `worksheet` (JS, Python and Go verifiers; two new vectors). hashbin syncs and living
  documents pass the two members through. Not run against live Microsoft.
- **hashbin MCP tools (2026-12-02, VX8/AN2).** hashbin `79ae64a`: `/mcp` adds `publish` (text up to
  256 KiB, paid like an upload), `list_uploads`, `get_content`, `list_aliases`, `set_alias` and
  `delete_content` (both `destructiveHint`). Each runs hashbin's own API route in-process as the
  caller verified on `/mcp`, so it needs that route's scope and keeps caveats, spend caps and money
  headers; `/mcp` takes any tool's scope. `spec/tools/hashbin.org.json` and the gateway's generated
  tool list are refreshed (`scripts/sync-tool-catalogs.mjs`), so `/mcp/all` exposes them as
  `hashbin_*`.
- **Graph through Event Grid (2026-12-02, MS4 §8.3, VX4(b)).** A Microsoft route's destination may
  be `{ kind: "event_grid", azure_subscription_id, resource_group, partner_topic, location }`: DBA
  opens the Graph subscription with `EventGrid:?…` as both notification URLs (no validation echo,
  no delta cursor), renews it and charges `provider_watch` as any route, and delivers nothing
  itself (`watchMode` `none`; stray notifications are refused). subetha `90b220f` adds the `azure`
  ingest provider: the source secret as the `x-ingest-secret` delivery header or `?code=`, both
  handshakes (CloudEvents `OPTIONS`, `SubscriptionValidationEvent`), CloudEvents or Event Grid
  schema in batches of up to 100, thin `azure.<type>` events without `clientState` or resource
  data. The owner authorizes Microsoft Graph as a partner in Azure and activates the partner topic.
  Not tried against real Azure.
- **Operator payer (2026-12-02, VX10 `balance`).** `POST /api/v1/claude/messages` takes `payer:
  "balance"`; a device grant's `limits.payers` is now an order (with no live link, the next listed
  payer pays; never `balance` unless listed). DBA's own Anthropic organization is reached like a
  link, by workload identity for `dba:operator:anthropic` (`DBA_OPERATOR_PAYERS`, no key stored),
  behind flag `operator_payers` (off: D26). The account's object charges `broker_fee` and holds the
  most the call can cost (bytes + 4096 prompt tokens at the cache-write rate, `max_tokens` output);
  the reported usage (JSON or the stream's `message_start`/`message_delta`) is charged at
  `ceil(1.64 × list cost) + operator_tokens` (14 µ$, its floor) and the rest released; vendor
  refusals cost only the fee; a hold nobody settles is charged in full after 15 minutes (next hold or
  the alarm). A capped credential's month spend counts tokens. Only text, tool and thinking content,
  no server tools, fast mode or fallbacks, on Fable 5.2, Opus 5.5, Sonnet 5.5 and Haiku 5.5 (list
  prices in `OPERATOR_MODELS`). The vendor sees a per-account `metadata.user_id`. Not tried against
  a real operator organization. **Next:** OpenAI/Gemini operator list prices (need checked vendor
  pages), Pub/Sub sources (D35), VX7 sign-in adapters.
- **Pub/Sub sources: Forms (2026-12-02, GO4 §8.1).** A Google route may watch `form:<id>`
  (`google:forms:read`): DBA creates a Forms `RESPONSES` watch publishing to the operator topic
  (`GOOGLE_PUBSUB_TOPIC`), with a watch id it chooses (`g<Google sub>-<random>`) so a push finds its
  installation without an index; the alarm renews it at two-thirds of its seven days and the route's
  deletion deletes it. The operator push subscription calls `POST /api/v1/google/push` (PUBLIC,
  free) with a Google-signed OIDC token: `iss` accounts.google.com, `aud` that URL, `email` =
  `GOOGLE_PUBSUB_PUSH_ACCOUNT`, verified; otherwise 401. A verified push only marks the route for
  catch-up (Pub/Sub watches accept no channel calls, channel watches no pushes); the alarm lists
  responses with `timestamp >=` the cursor and delivers one `response` event per response (id,
  times, respondent, answer count, never answers), deduplicated, at `provider_watch_event`. Behind
  flag `google_pubsub_sources` (off: D35, and the operator must let Forms publish to the topic).
  Not tried against real Google. **Next:** Gmail watch on a delegated link and the Workspace Events
  API (Chat, Meet, Drive), which need an index from subscription to installation.
- **Vendor sign-in adapters (2026-12-02, VX7; GH2, MS3, GO3).** Linked identities no longer come
  only from the local dev route. `POST /api/v1/identities/link { provider, redirect_uri? }`
  (session, recent sign-in) answers the vendor's sign-in URL for DBA's operator OAuth client, with
  a `state` kept on the account for ten minutes (at most five waiting) and a PKCE verifier that
  never leaves DBA; `POST /api/v1/identities/link/finish { state, code }` takes the state once and
  links what the vendor proves (`src/services/identity-signin.js`): GitHub `GET /user` (`id`,
  `login`), then the token is deleted at GitHub; Microsoft's ID token from the token endpoint
  (`aud` = the client, `iss` = `…/<tid>/v2.0`, `tid` + `oid`; scope `openid profile email` only);
  Google OpenID userinfo (`sub`; the email shown only when verified), then the token is revoked.
  **Decisions:** the state is bound to the account that started it, so a crafted callback with
  someone else's code links nothing (a linked identity can pass org requirements and group gates
  and map inbound assertions, so link CSRF would be account takeover); the return page must be on
  DBA's own origin; linking is free, like connecting an installation; the Microsoft ID token is
  read without a signature check because it comes straight from the token endpoint over TLS (OIDC
  Core §3.1.3.7). Behind each vendor's operator-app flag; not tried against real vendors. **Left:**
  a dashboard "Link" button (the API is ready), Claude and ChatGPT sign-ins (no registration yet),
  Graph group and Google Directory membership adapters (G6).
- **Operator payer: OpenAI and Gemini (2026-12-02, VX10 `balance`; OA7, GO13 operator parts).**
  `payer: "balance"` now works on `POST /api/v1/openai/responses` (DBA's OpenAI organization by
  WIF, `dba:operator:openai`; `store: false` and the per-account `safety_identifier`) and
  `POST /api/v1/gemini/generate` (Vertex in the operator's Google project, `dba:operator:google`,
  `DBA_OPERATOR_PAYERS.google` needs `project_id` and `region`; nothing identifying the account is
  sent). What each family may send and how its usage reads is `src/services/operator-families.js`:
  OpenAI takes text, reasoning and function/custom tool items only, no `service_tier`, `include`
  or any `prompt_cache…` option or breakpoint (so caching stays at the default 30 minutes); usage
  is `input_tokens` less cached reads and writes, 12-hour writes counted twice (their rate is
  exactly twice the 30-minute one), from the JSON or the stream's `response.completed`/
  `incomplete`/`failed`. Gemini takes text, thought, function call/response parts (no media,
  no `parts` inside a function response), only `functionDeclarations` tools, one text candidate;
  usage is `usageMetadata` (prompt + tool-use prompt less cached; output = candidates + thoughts,
  or total less prompt if larger), the last one a stream sends. `OPERATOR_MODELS` now names every
  rate, cache writes included (Claude 2× input). **Prices** (read 2026-12-02 from
  developers.openai.com/api/docs/pricing and cloud.google.com/model-garden/pricing, Standard tier):
  gpt-6.2-astra $8/$40 (cached $0.40, 30-min write $10), gpt-6.2-sol $2/$10, gpt-6.1-terra $1/$5,
  gpt-6-luna $0.10/$0.50, each at 2× input and 1.5× output above 272K input tokens; Gemini at the non-global
  endpoint rates (10% above global): gemini-4-neon $3.30/$16.50, -hydrogen $1.65/$8.25, -carbon and
  -argon $4.40/$22 (their prices from 2026-12-01). **Decisions:** Gemini 3.x Flash models are left
  out while their introductory prices run (to 2026-12-31); Neon/Hydrogen cache-write rates (charged
  by Google from 2027-01-12) only bound the hold, since explicit caches are refused; promotional
  credits are ignored. Not tried against real vendors. **Left:** images/documents priced by a token count, Linked
  billing (AN7), live checks once the operator organizations are registered (D26/D29/D35).
- **Pub/Sub sources: Chat and Meet spaces (2026-12-02, GO4 §8.1).** A Google route may watch
  `space:<id>` (a Chat space, `google:chat:read` = `chat.messages.readonly`) or `meet:<id>` (a Meet
  space, `google:meet:read` = `meetings.space.readonly`; RegistryDO seed v15) with events
  `chat.message.created|updated|deleted` or `meet.conference.started|ended`,
  `meet.recording.fileGenerated`, `meet.transcript.fileGenerated` (`*` = all of the source's).
  DBA makes a Workspace Events API subscription publishing to the operator topic, without resource
  data, so it lives seven days and each event names only what changed (`item.name`, plus the
  CloudEvent's subject and time); nothing is read at delivery, which is charged
  `provider_watch_event` as before. Google picks the subscription id, so each subscription has an
  index row in its own ProviderDO (`google:subscriptions:<id>` → installation), written on create
  and deleted on removal; `POST /api/v1/google/push` finds the installation from `ce-source`.
  Renewal PATCHes `ttl` to 0 (the longest); `expirationReminder` renews now, `suspended`/`expired`
  make a new subscription (dropping the old), and so does a renewal that finds it suspended, since
  the lifecycle event cannot arrive when Google's publishing is what failed. Drive stays on its
  push channels (its Events API is a preview). Shapes come from Google's guides (create/patch
  answer long-running operations; `ce-*` attributes; event type strings, which Google's own pages
  disagree on in places): `docs/ops/live-checks.md` lists what to confirm. Not tried against real
  Google. **Next:** Gmail `users.watch` on a delegated `workspace` link (D33: the operator client
  holds no Gmail read scope), which needs the link's delegation token from the alarm.
- **Google workspace links (2026-12-02, GO2 §7.3).** A Google link may be `workspace` (alone:
  delegation reaches every user in the domain, so it gets its own service account) with
  `target.service_account`, `domains` (1–10) and `delegated_scopes` from `WORKSPACE_SCOPES`
  (`gmail.metadata`, `gmail.readonly`, `admin.directory.group.readonly`,
  `admin.directory.group.member.readonly`). Its operation `workspace` exchanges at STS for the
  federated principal only (scope `iam`, no impersonation); `delegate` has IAM `signJwt` sign
  `{ iss: SA, sub: user, scope, aud: oauth2 token URL, exp: +1 h }` and trades it with the JWT-bearer
  grant, so no key exists. Verification has IAM sign a JWT addressed to nobody (Token Creator is
  in place); the super admin's grant is proven only by first use. The token is internal:
  `POST /api/v1/links/:id/token` answers 403 `operation_not_handed_out`; the AccountDO operation
  `delegated-token { id, user, scopes }` (free; features charge their own price) checks the user's
  domain (`mailbox_not_in_link`) and scopes (`scope_not_delegated`), caches per user and scopes in
  memory, marks the link `needs_attention` when STS refuses, and answers 403 `delegation_refused`
  (link untouched) when Google refuses one user or scope. Setup snippet grants
  `roles/iam.serviceAccountTokenCreator` and prints the client id for the Admin console; the
  dashboard form takes domains and scopes as lists. Not tried against real Google. **Next:** Gmail
  `users.watch` on such a link (a route whose installation is the link, the topic in the link's
  project, `POST /api/v1/google/push/<route>`), then the Directory membership adapter (G6).
- **Gmail watch on workspace links (2026-12-03, GO4 §8.1, GO2 §7.3).** A Google route's source may
  be `mailbox:<email>` with `link_id`: the link must be a live `workspace` link holding a Gmail
  scope (metadata preferred over readonly) and naming `target.gmail_topic` (with `project_id`;
  its setup snippet now creates the topic, grants `gmail-api-push` Publisher and makes the push
  subscription to `POST /api/v1/google/push/<link id>` authenticated as the link's service
  account). The route lives in the link's own ProviderDO (`google:link:<id>`, whose `install` row
  records that account) and acts with `delegated-token` for its mailbox (`watchToken` in
  `watches.js`; the alarm's renewals and catch-ups too). A push is verified against that URL and
  account, names the mailbox, and marks every live route on it for catch-up; the alarm lists
  INBOX `messageAdded` history from the route's history id (≤ 25 per step) and reads each
  message's From, Subject and Date (`format=metadata`, no body); a 404 history id starts again
  with one `resync` event. The watch's stated expiry is cut to 36 h, so it is renewed daily, and
  each renewal catches up (`catch_up`), covering pushes Gmail drops. Deleting the last route on a
  mailbox calls `users.stop`; a link deleted, refused or narrowed stops its routes at renewal
  (`stopped_reason` = the refusal code). Route lists and deletes include workspace links. Not
  tried against real Google (`docs/ops/live-checks.md` §2.1b). **Next:** the Directory
  membership adapter (G6) on workspace links.
- **Google Directory membership sync (2026-12-03, VX7 G6; GO3 §13.2, GO2 §7.3).** A workspace
  link holding `admin.directory.group.readonly` and `admin.directory.customer.readonly` (new in
  `WORKSPACE_SCOPES`) can sync up to ten groups: `PUT /api/v1/google/directory/<link>` with a
  Groups Reader `admin` in the link's domains checks the customer id and resolves each group with
  Google now (`trust_change`); GET shows counts only; DELETE stops it. The link's ProviderDO
  alarm runs daily: `members.list` with nested members (≤ 5 pages of 200 per group), a per-user
  snapshot (`dir:u:<sub>`) diffed into facts for `google|<customer>` (removals first), charged
  `directory_sync` + `directory_fact` × facts before any write, then written 50 per wake through
  `recordMembership`. **Decisions:** the roster key is the member's Directory `id`, taken to equal
  the Google `sub` (live check); organisation facts are the link's domain users seen active in a
  synced group, written out only on suspension (someone may still be in another group or link);
  facts live 3 days and are rewritten every other day, so a stopped sync lapses instead of
  revoking in bulk; a group read only in part removes nobody; a deleted group removes everyone;
  the link refusals, `directory_refused` and an empty balance stop the sync. `worstCaseCost` now
  counts `rowReads` (the snapshot). Not tried against real Google (live-checks §2.1c). **Next:**
  the Graph membership adapter (Entra, on MS1), a dashboard form for the sync, the dashboard Link
  button.
- **Entra group sync (2026-12-03, VX7 G6; MS2, MS §12.3).** An Azure link of kind `graph` whose
  app holds `GroupMember.Read.All` (application, admin consent) can sync up to ten Entra groups:
  `PUT /api/v1/microsoft/directory/<link>` with group object ids reads each group with Graph now
  (`trust_change`); GET shows counts only; DELETE stops it. The daily run reads
  `transitiveMembers/microsoft.graph.user` (`id`, `accountEnabled`, `userType`; ≤ 5 pages of 200)
  with an app-only token from the new AccountDO op `app-token` (never handed out; it shares the
  link token cache and marks the link as needing attention on a refused exchange) and writes into
  `entra|<tenant id>` for `microsoft|<tenant id>|<object id>`. The Google sync's diff, batches,
  charges and routes moved to `src/providers/platform/directory-sync.js`; `directory-google.js`
  and `directory-entra.js` are adapters, and the ProviderDO alarm picks one by the sync's
  provider. **Decisions:** a daily read, not change notifications; a tenant link, not the MS1
  operator app (D32); guests skipped; a disabled account written out at once; same prices as
  Google. Not tried against real Entra (live-checks §2.2a). **Next:** a dashboard form for both
  syncs, the dashboard Link button.
- **Dashboard group sync panel (2026-12-03, VX7 G6).** Link cards that can carry a sync (Google
  `workspace`, Azure `graph`) get a "Google group sync" / "Entra group sync" panel that GETs the
  sync when opened (one request per opened panel, not per page load), shows status, the
  organization, each group's active-member count and the read times, and offers start/change
  (`trust_change`) and stop once the link is live; a stopped sync says why. The directory flags
  are on in local dev (`local: true`), still off in production. Tests: `src/directory-form.test.js`
  and a Playwright case in `frontend/tests/links.spec.js`. **Next:** the dashboard Link button,
  GitHub's daily reconcile.
- **Dashboard Link button (2026-12-03, VX7; GH2, MS3, GO3).** The Account page has a Linked
  accounts section (`frontend/js/dashboard-identities.js`): the account's GitHub, Microsoft and
  Google identities with Unlink, and a Link button per vendor that starts
  `POST /api/v1/identities/link` and sends the browser to the vendor. The vendor returns to
  `/app.html?code&state`; on load the dashboard posts them to `/identities/link/finish`, strips
  them from the address and opens the Account page. **Decision:** the page keeps the state it
  started in sessionStorage and finishes only that one, so a crafted callback link posts nothing
  (the server's account-bound state already makes it link nothing). The operator apps are still
  behind their flags, so in production the buttons report that the vendor is not available yet.
  Tests: `frontend/tests/identities.spec.js`. **Next:** GitHub's daily reconcile.
- **GitHub daily reconcile (2026-12-03, VX7 G6; GH7).** `src/providers/platform/directory-github.js`
  adds GitHub to the directory sync core: `PUT /api/v1/github/directory/<installation id>` (flag
  `github_directory`, on in local dev only; needs `github_app`) by an account that connected an
  organisation installation with Members (read), naming 0–10 team slugs. Each day the
  installation's ProviderDO alarm mints a `members: read` installation token, checks the
  installation still belongs to the organisation (and takes its current login), and reads the
  organisation's members (owners as role `admin`) and each team (child teams included; a renamed
  team is found by id) into `github|<org id>`. **Decisions:** the reconcile is opt-in and paid like
  the Google and Entra syncs (`trust_change` to start, `directory_sync` + `directory_fact`), kept
  by the account that started it (409 `directory_in_use` for others while it runs; it stops when
  that account disconnects the installation, and a stopped one may be taken over); the core gained
  an organisation-wide member list with roles (`orgMembers`), so every organisation member gets an
  organisation fact and one missing from a complete list is written out at once; webhook facts now
  live 3 days like the reconcile's (they lived 1 day, so without a run they lapsed daily). No
  dashboard panel: GitHub installations have no dashboard page yet. Tests:
  `src/github-directory.test.js`. Not tried against real GitHub (live-checks "GitHub membership
  reconcile"). **Next:** moderation screening before operator-paid OpenAI calls, or Claude and
  ChatGPT sign-ins once their vendor registrations exist.
- **Moderation before operator-paid OpenAI calls (2026-12-03, VX10; OA7 §11.3).**
  `src/services/operator-moderation.js`: before an operator-paid `POST /api/v1/openai/responses`
  runs in DBA's own OpenAI organization, every text it carries (instructions, message text,
  function arguments and outputs, custom tool input and output) is screened with OpenAI's free
  `omni-moderation-latest`, in one request of at most 32 strings of 32 768 characters (which
  covers the 1 MiB body), with the operator's own token. **Decisions:** refused with 400
  `content_flagged` (the categories only, never the text) when a flagged category scores ≥ 0.8,
  and whenever `sexual/minors` is flagged; the call is never sent unscreened (503
  `moderation_unavailable` when OpenAI cannot screen it); `broker_fee` stands on either refusal
  and the token hold is released, as for other vendor refusals; links are not screened (the
  link owner's own organization), nor Claude or Gemini operator calls (their content is not sent
  to a second vendor). The extra subrequest is counted in `operator_tokens`, which moves to its
  new 15 µ$ floor (was 14; the payer is off in production). Tests: `src/broker-operator-families.test.js`. Not tried against real OpenAI (the
  operator organization is not registered yet). **Next:** Claude and ChatGPT sign-ins once their
  vendor registrations exist; subetha moderation and hashbin dispute triage (OA8) can now reuse
  the screening.
- **Moderation route for sites (2026-12-03, OA8 §11.4).** `POST /api/v1/openai/moderations`
  (`src/api/moderation.js`) runs OpenAI's free `omni-moderation-latest` in DBA's own OpenAI
  organization for a site screening what its users publish: 1–32 texts of up to 32 768
  characters; the answer is OpenAI's per-input verdicts plus DBA's `refused` categories (≥ 0.8, or
  `sexual/minors` whenever flagged, the same bar as the operator-paid screening). **Decisions:**
  `moderation` 10 µ$ per call (its floor; OpenAI charges nothing), charged once OpenAI is called;
  a device grant names `openai/omni-moderation-latest` under `models:invoke` and lists `balance`
  in `limits.payers` (the balance pays), and its `spend_usd_per_month` caps it; off with the
  operator payer. Tests: `src/openai-moderation.test.js`. **Next:** subetha's per-topic
  moderation on it.
- **Subetha topic moderation (2026-12-03, OA8 §11.4; subetha `94983ce`).** `kind: "moderate"`
  in subetha's `PUT /v1/transforms` screens every unencrypted message (signed ones too: moderation
  only reads them) through the route above on the topic's own DBA credential, whose grant names
  only `openai/omni-moderation-latest` with `limits.payers: ["balance"]`, and refuses flagged ones
  with 403 `forbidden` and `moderation.categories`. **Decisions:** it is a transform kind, so it
  reuses the topic credential's approval, renewal, revocation and `on_failure` (deliver/reject
  when DBA cannot screen) and subetha's `transform` price per message; a topic therefore has
  either moderation or another transform, not both; subetha reuses its existing `forbidden` code
  rather than adding an error to its spec and SDKs; subetha checks that an approved grant pays
  exactly as asked (no `payers` for link transforms, `["balance"]` for moderation). Subetha's
  vendored verifier was refreshed to DBA `e39fc8a` (it did not know `limits.payers`). Tests:
  subetha `workers/api/test/moderation.test.ts` (fake DBA). Not run on the joined stack or live
  (the operator payer is off). **Next:** hashbin's dispute triage on the same route, or Claude and
  ChatGPT sign-ins once their vendor registrations exist.
- **Hashbin dispute triage (2026-12-03, OA8 §11.4; hashbin `8311113`).** A new dispute of text
  content is screened after it is filed with the route above, using `DBA_MODERATION_KEY`: a DBA
  API key of hashbin's own account with `models:invoke` (an API key, not a device credential: the
  site pays for its own moderation, so no per-user approval applies). The first 96 KiB is sent;
  images, other binary content and alias disputes are not screened. **Decisions:** the verdict is
  advisory: it is kept on the dispute as `triage` for hashbin's admins only (never on the public
  dispute views), flagged disputes sort right after intimate-image reports, and `sexual/minors`
  raises a critical admin alert; nothing is removed or restored without an admin. It replaces
  the OpenRouter call planned in hashbin's `todo/content_dispute_resolution.md`; a model review
  that decides (its Tier 2) is not built. Tests: hashbin `src/services/dispute-triage.test.js`
  (fake DBA). Not run live (the operator payer is off). **Next:** Claude and ChatGPT sign-ins
  once their vendor registrations exist.
