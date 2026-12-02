# Vendor integrations: progress log

Progress on [vendor_integrations.md](vendor_integrations.md) (STATUS B17), newest last, with the
decisions made while building (change them there if they turn out wrong).

Entries from 2026-11-29 (wave 0 and the start of wave 1) are in
[vendor_integrations_progress_2026-11-29.md](vendor_integrations_progress_2026-11-29.md); entries from
2026-11-30 (wave 1 in DBA) are in [vendor_integrations_progress_2026-11-30.md](vendor_integrations_progress_2026-11-30.md).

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

- **2026-12-01, subetha `ask` (VX10 site feature).** `POST /v1/ask?topic=…` with `{question,
  since?}` and the MCP `ask` tool answer from the topic's newest readable messages (100, 48 KB;
  encrypted ones skipped), citing only message ids the model was given. Decisions: `ask` runs on
  the topic's existing transform credential rather than a second one, so the owner approves one
  model and one monthly budget for both; the owner turns it on with `ask: "owner" | "readers"` in
  `PUT /v1/transforms` (a change applied at once, no new approval), and `kind: "none"` sets up a
  credential for asking only (TopicDO keeps no transform summary, so publishing pays nothing extra).
  The owner pays, never the caller: subetha's `ask` (13 µ$) and the ordinary poll fees for reading
  the backlog, with the model and DBA's fee on the owner's link; `readers` lets anyone allowed to
  read the topic (with the subscribe scope) spend that budget, which the docs say. The backlog is
  read through TopicDO's poll, so read rules, transports and caps apply exactly as a poll; messages
  go as one labelled data block, the question separately, with a fixed `{answer, message_ids}`
  schema. The broker call is now shared with transforms (`brokerCall` in transform-run.ts). Proved
  in `verifyJoinedTransform` (turning `ask` on the same grant, then an answer through the real DBA
  broker and the fake Vertex). DBA's copies of subetha's and cronly's tool catalogs were synced
  (cronly's balance tool now asks for `cronly:account:read`). **Next:** subetha moderation and
  hashbin dispute triage wait on operator payers (wave 2); hashbin notes on the content page and
  optional automatic steps at upload.

- **2026-12-01, hashbin keeps provenance statements (VX12, GH5 Actions path end to end).**
  `POST /api/content/:cid/provenance` on hashbin takes `{statement}` from the content's publisher
  (`content:write`, 1¢; the same statement again is free) and verifies it once with the vendored
  `verifyProvenance`: DBA's JWKS (refetched on an unknown kid), `aud` hashbin.org, the SHA-256 of
  the stored bytes (streamed through `DigestStream` on Workers, uploads reach 90 MB) and `sub`
  equal to the publisher's linked DBA account (`wrong_publisher` otherwise). Decisions: statements
  are kept in the publisher's profile beside the publish-step notes (newest 8 per CID, deduplicated
  by `jti`), since content is immutable and shared by hash; attaching is a separate call after the
  upload rather than an upload header, so the upload path is unchanged and a statement can follow
  later (a CI job hashes locally, but a Claude or Drive source may come afterwards). The public
  `GET /api/content/:cid/provenance` returns each statement with its JWS so anyone can check it
  again, and `source_verified: false` for `publisher` sources. The content page shows a "Where it
  came from" card with the statements and the publish-step notes (hashbin `docs/provenance.md`).
  Proved in `verifyJoinedVendors` (`docs/samples/joined-vendors.mjs`): the keyless CI job asks DBA
  for a `github.actions` statement with its workload credential, attaches it, a tampered one is
  refused, and the public read names the run. `hashbin-publish` in
  [curtcox/dba-actions](https://github.com/curtcox/dba-actions) (47acb87) does the same in a real
  workflow after `setup-dba` (stub-tested in its CI, not yet run live). **Next:** `proxy`
  statements wait on GH1 and the vendor import paths.

- **2026-12-01, long agent sessions finished by Anthropic's webhooks (VX10 sessions, VX4(b); AN
  §13.2).** cronly's `agent_session` gains `mode: "result"` (`{agent, timeout_seconds?}` only):
  a job triggered through Subetha reads the session named in an ingested Anthropic webhook
  (`data_id`, or a plain `session_id` input) and its events through the broker (two broker fees)
  and maps the outcome exactly as a waiting start run does (shared `stoppedOutcome`), with
  `started_by` from the session's cronly metadata. Decisions: a second, webhook-triggered run
  rather than keeping the start run open (cronly holds expire in two minutes, and a run is
  prepaid work, not a wait); Subetha now tags each ingested event with the vendor's own type, so
  a subscription's existing tag filter sends only `session.status_idle` / `…_terminated` to the
  trigger (no new filter language, and running/rescheduled events cost nothing); events cronly
  cannot finish succeed as `skipped` (`not_finished`, `not_a_session`, `not_started_here`,
  `other_agent`) so one topic can feed one result job per agent; sessions ending within a
  minute of each other ride Subetha's 429 retries past cronly's one-run-a-minute limit. Proved
  by `verifyJoinedSessionWebhooks` (`docs/samples/joined-agent-webhooks.mjs`): a start job with
  `wait: false`, a Standard Webhooks delivery signed with the Console secret into Subetha's
  ingest (a forged one refused, a running event filtered out), and the result job's run
  finishing with the agent's message and the starting job and run. **Next:** the live check of
  Anthropic's real webhook payload shape and type names (AN12; cronly also accepts the session id
  as the event's own `id`); OpenAI agent sessions after the Agents API re-check. Siblings: subetha 8e4ff41 (also fixes the ingest answer's message id, which was always null), cronly c3dac88.

- **2026-12-01, hashbin automatic publish steps (VX10 site feature).** `auto: "public" |
  "private"` in hashbin's step settings runs the configured steps that fit every new upload
  (text: summary, translation, metadata; images: alt text), after the upload's answer through the
  Worker's `ctx.waitUntil` (now threaded to API handlers as `request.waitUntil`). Decisions: the
  account pays the 1¢ steps from its own balance, not the uploading app's or credential's
  spending limit, since the account chose them; changing `auto` needs no new DBA approval (the
  grant is unchanged); re-uploads that only extend content run nothing; balance, credential or
  budget failures never fail the upload (failures are kept with the note, marked `auto`).
  `verifyJoinedPublishSteps` now turns `auto` on and sees a second upload's notes written by the
  fake Vertex with no steps call (hashbin 305b231).

- **2026-12-02, Apps Script ID tokens on the workload exchange (VX5, GO9).** A `google` trust
  policy accepts `match: { apps_script_client_id, subject }` as an alternative to service-account
  matching, pinning both Google's token audience (and `azp`, if present) and the effective user's
  immutable `sub`. The adapter supplies the expected audience to the shared verifier; the shared
  exchange, bearer record, fee and revocation path are unchanged. The resulting `wl.google` names
  the script client and user. For jti-less ID tokens, replay keys separate script audiences while
  preserving existing service-account/GitHub keys across deployment. Multiple audiences, mixed
  policies, other presenters/users/scripts and expired tokens are refused before charging.
  `google_apps_script_workloads` defaults off in production until the real Google check in
  `docs/ops/live-checks.md` §2.6 (on locally); disabling it stops creation and exchange, leaving
  service accounts available. Integration tests verify fees, existing cost bounds, revocation,
  no-jti replay and cross-script isolation. **Next:** the Apps Script `DBA.fetch` library with
  token caching and a CI-executed example, then the live check; no operator registration needed.

- **2026-12-02, Apps Script `DBA.fetch` source and executable notification (GO9, VX5/VX14).**
  `packages/apps-script/` has the library source, manifest and setup notes. `fetch(url, options)`
  adds the bearer exchange to UrlFetchApp, taking `dba: { policy }` and deriving the audience from
  an exact HTTPS sibling hostname. It supplies Authorization, disables redirects, requires HTTPS
  certificate validation and never retries site writes. A user lock serializes exchanges;
  UserProperties keeps the short-lived result (CacheService can evict early), keyed by caller
  script id, effective user's sub, client id, policy and site, because library properties are
  shared across including scripts. The raw Google ID token is not saved. Strict replay protection
  is preserved: after DBA-token expiry, an unchanged Google token raises `google_token_reused`
  until Google replaces it. This limits frequent triggers and cross-site calls; the live check
  must settle its suitability before the production flag defaults on. The service shim executes
  the actual library and `docs/samples/apps-script.js`; `joined-apps-script.mjs`, in
  `npm run test:joined`, proves two Subetha notifications with one paid exchange, topic isolation
  and policy revocation after the real verifier's status cache expires. Cost-count tests include
  day/month rollover within the existing workload_exchange counts. The root suite passes 1,346
  tests; lint and file sizes pass. **CI dependency:** the previously pinned Subetha build failed
  because `docs/transforms.md` was missing from its navigation; owner-approved Subetha `3997251`
  adds it (build, 28 site tests and its CI pass), and DBA now pins that full revision, also
  including the prior ingest-type fix. **Left:** live Apps Script execution and ID-token refresh
  checks, then a published, versioned library script id; production remains flagged off.

- **2026-12-02, joined CI pins caught up with the existing scenarios (VX14).** Once the Subetha
  docs build was repaired, CI reached an older Hashbin pin with no provenance route (404); its
  Cronly pin also predated the webhook-finished sessions scenario. The pins now match the clean,
  published revisions used by the passing local four-Worker suite: Hashbin `305b231` (provenance
  and automatic publish steps), Cronly `c3dac88` (agent_session result mode), Subetha `3997251`
  (ingest type tags and docs navigation fix). The local-stack runbook now says to update pins in
  the same change as a scenario that requires newer sibling features.

- **2026-12-02, signed fake MCP clients (VX14/VX6).** The reusable client driver accepts a
  disposable RS256 assertion signer and advertises its same-host JWKS in its CIMD document. Code
  redemption, refresh and authenticated replay each sign a fresh assertion for the discovered
  token endpoint. Tests run ChatGPT's key-bound stable refresh against all three sibling resources:
  a copied refresh token without the signing key is refused, while an authenticated refresh
  succeeds with the same refresh token and a working connector access token. The public-client
  profiles and their existing rotation/replay checks remain covered. **Next:** use the signer on
  the real four-Worker stack and run every known-client profile there.

- **2026-12-02, consistent ChatGPT refresh on DBA MCP (VX6).** Expanding the joined-client
  proof exposed that `/mcp` always rotated refresh tokens even for ChatGPT, while sibling
  connectors and the gateway honored its registered stable policy. DBA's own MCP refresh now
  uses that same policy, retaining the signed token and its client-key binding for stable
  clients. The account operation still validates its digest and client, bills each refresh and
  checks revocation; other clients still rotate with reuse detection. Regression coverage
  refreshes twice with signed assertions, refuses a copied token without the key, uses both
  replacement access tokens on `/mcp`, and confirms revocation stops refresh. Existing refresh
  cost bounds are unchanged.

- **2026-12-02, all known clients on the joined stack (VX14/VX6/VX8).** The real four-Worker
  proof now runs Claude, Claude Code, ChatGPT, Codex, Antigravity, Gemini CLI and DBA CLI profiles
  through their CIMD or loopback DCR registration, sibling consent and gateway calls. Each
  refreshes all three sibling resources, the gateway and DBA MCP, then uses every replacement
  token. ChatGPT signs fresh RS256 client assertions on redemption and refresh; a copied refresh
  token without its key is refused. Other profiles' old rotated refresh tokens end the shared
  connector, including gateway refresh. The fake-vendor server hosts all known CIMD documents
  and the public JWKS, retains the disposable private key, and signs only for the local token
  endpoint when given the launch's runner secret; the scenario checks unauthenticated signing
  is refused. Saved local contexts can rerun the proof against that same signer. This closes the
  signed-ChatGPT fake gap recorded on 2026-12-01, without claiming live vendor validation.
  Validation: the full four-Worker suite, 1,348 unit/integration/conformance tests, lint and file
  sizes pass; vendor registrations and hosted-client live checks remain open.

- **2026-12-02, plugin format validation (VX8).** Claude Code 2.1.326's native validator finds
  the gateway and all five skills. Its initial directory warnings (missing privacy URL and icon)
  are fixed with `privacyPolicyUrl` and a deterministic 512px, two-color PNG (33 KiB); the strict
  JSON check now has no manifest warnings or directory findings. The OpenAI build initially
  violated the canonical Agent Plugins 1.0.0 schemas: `skills` and `mcpServers` are not manifest
  members (both paths are conventional), and `mcp.json` requires its own matching `$schema`.
  The generator now emits compliant files. Unmodified versioned schemas, with their URLs and
  checksums, are pinned in `test-utils/schemas/`; the normal unit suite validates the generated
  build and refuses the old forms without network access. **Left:** Microsoft Agents Toolkit
  validation, Gemini CLI install, live host OAuth/tool checks and publication; a format pass
  does not claim any of those.

- **2026-12-02, Microsoft schemas and native host checks (VX8/VX14).** The three Microsoft
  package manifests pass the published Teams 1.30, declarative-agent 1.6 and plugin 2.4 schemas.
  Their unchanged values are now offline fixtures (the Teams schema's top-level maps are split
  to respect the data limit); normal tests compile them as draft-04 and check package references.
  The generator explicitly opts into dynamic MCP tool discovery (`functions: []`, runtime
  `run_for_functions: ["*"]`), which Microsoft's host guidance requires but its schema permits
  omitting. Gemini CLI 0.72.0 installs and enables the Google build and discovers the context,
  gateway and all five skills. `npm run test:plugin-hosts` now repeats both that install/list
  proof and Claude Code 2.1.326's strict validation in disposable profiles with no host credentials
  or model calls; CI installs both pinned CLIs and runs it. **Left:** Agents Toolkit validation,
  real OAuth/tool calls from each host (including Antigravity), OAuth registration for the
  Microsoft package, and publication/listings.

- **2026-12-02, native Microsoft manifest validation in CI (VX8/VX14, MS7).** Agents Toolkit
  1.1.19's `atk validate --manifest-file` follows the generated Teams → declarative-agent → MCP
  action files and passes. `test:plugin-hosts` repeats it with telemetry disabled and a disposable
  HOME and stripped environment, then proves an invalid action URL is refused by the native
  validator. CI pins the CLI beside Claude and Gemini, with no Microsoft sign-in or model calls.
  The success diagnostic says “validation rules,” but source inspection confirms this mode is
  local manifest/schema validation, not Partner Center's authenticated package rules or test
  cases. The plugin README and live-check runbook now distinguish those. **Left:** authenticated
  package validation, Microsoft OAuth registration, all hosts' live OAuth/tool checks and listings.

- **2026-12-02, Microsoft agent-scoped skills (VX8, MS7).** The Microsoft build now includes
  the same five `SKILL.md` files as the other hosts, referenced by the declarative agent's
  `agent_skills` after upgrading its manifest to schema 1.9. Microsoft's app-level `agentSkills`
  is for skills exposed outside the agent in Copilot Chat; these skills need the agent's MCP
  action, so the plans now name the scoped property precisely. The agent keeps setup instructions
  and tells the host to load the matching skill for other workflows. Generation refuses more
  than eight skills, instruction bodies of 20,000 characters or more and unsafe directory names;
  drift tests check every copied byte and reference. The unchanged official 1.9 schema replaces
  the pinned 1.6 fixture. Native validation now also proves a skill without a description is
  refused. **Left:** authenticated package rules, OAuth registration and live Copilot workflows.

- **2026-12-02, reproducible plugin review archives (VX8).** `npm run package:plugins` builds
  one ZIP per host and Power Platform connector from the shared generator, including hidden
  Claude manifests and Microsoft's skills and icons at their referenced paths. Sorted paths,
  fixed timestamps and permissions, plus a SHA-256 inventory of archives and members, make the
  review snapshot reproducible with the same Node/zlib version. Only generator outputs are
  included, so unrelated checkout files cannot enter the archives. Artifacts stay in ignored
  `build-reports/plugins/<version>/`; the inventory names pending live/vendor checks and the
  Microsoft OAuth placeholder. **Left:** the common directory review cases and account/video
  handoff, followed by the existing live checks and vendor registrations before listing.

- **2026-12-02, shared directory review kit (VX8/VX14).** The package command now includes
  five positive and three negative workflows, checked against the actual gateway tool schemas,
  plus a handoff for a dedicated funded reviewer account, private fixtures, a video and cleanup.
  Source legal/support URLs are copied into the review metadata. The read-only cases stay
  read-only; the notification case requires an estimate and approval before delivery with a
  $0.01 ceiling (gateway/read fees separate). Negative cases cover missing scope, unconnected
  sites and revocation. An editable evidence template starts all eight cases as `not_run` for
  each host; the original cases and instructions are checksummed separately. CI uploads the
  bundles only after native host checks, retained for 14 days; the handoff also requires the
  same run's other jobs to pass. No account, deposit, video, live result or submission is
  fabricated by packaging. **Left:** owner/vendor account setup, video and actual live review
  results; Microsoft OAuth registration and authenticated package rules; publication/listings.

- **2026-12-02, broker output limits (VX10).** Device grants can carry
  `limits.max_output_tokens` (1–64,000), validated and returned as an audience caveat by all three
  verifiers and online authorization. The broker checks Claude's `max_tokens`, OpenAI's
  `max_output_tokens` and Gemini's `generationConfig.maxOutputTokens` before any fee, link exchange
  or model request; an excess is a free 403 `output_limit_exceeded`. Only grants permitting the
  requested output contribute a spending allowance, so a short-answer grant with unlimited spend
  cannot fund a long answer allowed by a different, budgeted grant. Dashboard-device grants obey
  the same cap. Background-response reads and Managed Agents session operations have no requested
  model-output count; this limit does not control an agent's internal calls. Older verifiers fail
  closed on the new field. Server tools remain off; tool permissions and payer restrictions are
  still separate VX10 work, and operator payers still wait on registrations.

- **2026-12-02, broker payer and link restrictions (VX10).** Device grants can now carry
  `limits.payers` (1–3 distinct values from `linked`, `link`, `balance` in preference order) and
  `limits.links` (1–16 distinct `lnk_…` ids), validated and returned as audience caveats by all
  three verifiers and online authorization (split into `model-limits.js` / `model_limits.py` to
  keep `grants.js` and `grants.py` well under their 32 KiB limit). Before charging or exchanging a
  token, the broker checks `payers` (403 `payer_not_granted` when no matching grant permits an
  available payer) and `links` (403 `link_not_granted` for an unpermitted link on model calls,
  background-response follow-ups and Managed Agents sessions). When a grant pins `links` and the
  caller omits `link`, `chooseLink` restricts candidates to permitted links — auto-selecting when
  exactly one permitted live link serves the family and never leaking unpermitted link ids in
  `link_required`. Monthly spend caps are computed strictly from grants matching the chosen link
  so one complete matching grant governs model, output, payer, link and spend without adding DO
  requests. The grant builder adds `Model payers` and `Pinned provider links`. **Next:** per-grant
  `limits.tools` allow-lists for client function tools and named server tools; operator payers
  still wait on registrations.

- **2026-12-02, broker tool permissions (VX10).** Device grants can now carry `limits.tools`
  (1–64 distinct entries from `function`, `function:<name>`, or the five named server tools
  `web_search`, `web_fetch`, `code_execution`, `file_search`, `image_generation`), validated and
  returned as an audience caveat by all three verifiers and online authorization. `broker-tools.js`
  classifies tools and `tool_choice`/`toolConfig` across Claude, OpenAI and Gemini before any
  charge or link exchange, failing closed (400 `tools_not_allowed`) on remote MCP, containers and
  unknown tool types. Device grants still deny all tools when `limits.tools` is absent (403
  `tools_not_granted`), and one complete matching grant governs model, output, payer, link, tools
  and monthly spend. Unrestricted `models:invoke` callers (sessions, API keys, and `dba:session`
  grants without `limits.tools`) may pass client function tools by default and opt into named
  server tools explicitly via `DBA-Allow-Server-Tools` (which can never widen a device grant). The
  grant builder adds `Allowed model tools`. **Next:** unblocked Wave 1/3 items (VX8/VX9 recipes &
  skill publishing, VX4/OA4 MCP Events, VX12 enhance/import helpers); operator payers still wait on
  vendor registrations.

- **2026-12-02, shared skill publisher for Anthropic and OpenAI (VX8).** Added
  `scripts/publish-skills.mjs --provider anthropic|openai` (`npm run publish:skills`) reading the
  single source of truth in `packages/plugin/skills/*/SKILL.md` via `readPluginSource`. Validates
  each skill's front matter and size bounds, supports `--dry-run`, `--skill <name>`, `--update
  <skill_id>`, `--base-url` and `--json`. Anthropic uploads multipart `files[]` with `display_title`
  and `anthropic-beta: skills-2025-10-02` (API key or `DBA_SKILL_TOKEN` Bearer); OpenAI uploads a
  deterministic ZIP built with `zipFiles` from `scripts/plugin-archives.mjs`. Unit tests in
  `scripts/publish-skills.test.js` verify both providers, dry-runs, version updates, error surfaces
  and every checked-in skill without network calls. **Next:** VX12 enhance skill and porting
  checker, then VX9 remaining hosted-agent recipes and policy presets.

- **2026-12-02, shared enhance skill and porting checker (VX12/VX8).** Added
  `packages/plugin/skills/enhance-for-hashbin/SKILL.md` (sixth shared skill across all four plugin
  builds, inside Microsoft's 8-skill limit) covering the unified porting table for Claude artifacts
  (`window.storage`/`window.claude`), ChatGPT/MCP Apps (`window.openai.*`/`ui/*`), and Google AI
  Studio / Gemini Canvas (`GEMINI_API_KEY`/`GoogleGenAI`), provenance attachment and reverse mode.
  Added `packages/cli/enhance.js` and `dba enhance-check [--strict] [--json] <file...>` to scan
  local HTML/JS files against that same table: embedded Anthropic, OpenAI, Google, GitHub and DBA
  secrets fail with errors (redacted, never echoed), and host-specific runtime calls report porting
  replacements. Rebuilt all four plugin builds and checked schemas and archives. **Next:** VX9
  remaining hosted-agent recipes and gateway policy presets.

- **2026-12-02, remaining hosted-agent recipes and gateway policy presets (VX9).** Extended
  `GET /api/v1/gateway/policy` with `host=foundry` (`allowed_tools` + `require_approval` split) and
  `host=adk` (`tool_filter` read-only default + `write_tools`/`destructive_tools` lists), generated
  from the gateway tool annotations beside `managed-agents`, `responses` and `codex`. Expanded
  `frontend/docs/agents.html` with recipes for OpenAI Responses API remote MCP, Microsoft Foundry
  Agent Service + Azure Key Vault, Google ADK `McpToolset`, and AppSheet webhooks. **Next:**
  remaining Wave 2/3 items as vendor registrations (D23, D26, D29, D32, D35) and live checks land.

- **2026-12-02, OpenAI Realtime secrets and Anthropic usage reads on links (VX10/OA11/AN §11.2).**
  Added `POST /api/v1/openai/realtime/client_secrets` (family `openai-realtime`, OpenAI link
  operation `realtime`, TTL 10–120 s, per-account `OpenAI-Safety-Identifier` header, enforcing
  `openai-realtime/<model>` grants plus `max_output_tokens` including `"inf"`, `payers`, `links`,
  `tools` and monthly spend) and `GET /api/v1/claude/usage` (family `claude-usage`, Anthropic link
  operation `usage`, `links:read`, supporting `report=messages|cost` with validated ISO UTC and
  `group_by` parameters). Both share the `broker_fee` (20 µ$, D37) path and pass DO request and
  row-write bounds in `src/broker-extras.test.js`. **Next:** Looker Studio community connector
  package (`VX8/GO9`) and Firebase Identity Platform OIDC CI sample (`GO11`).

- **2026-12-02, Looker Studio community connector source (VX8/GO9).** Added
  `packages/looker-studio/` (`appsscript.json`, `connector.js`, `connector.test.js`, `README.md`)
  implementing the Looker Studio OAuth2 Community Connector contract against DBA's `looker-studio`
  registered-client preset (secrets in Script Properties, tight `urlFetchWhitelist`, no redirects,
  HTTPS certificate validation). Exposes three datasets (`dba_spend`, `cronly_runs`,
  `subetha_topics`) with date-range and prefix filtering and clear 401/402 user errors, verified in
  CI by executing the real Apps Script source under a Looker Studio/OAuth2 shim. Live deployment
  and gallery listing remain owner steps. **Next:** Firebase Identity Platform OIDC CI sample
  (`GO11`).

- **2026-12-02, Firebase Identity Platform confidential OIDC support and CI sample (VX6/GO11).**
  Added the `firebase` redirect preset (`https://<project-id>.firebaseapp.com/__/auth/handler` and
  `*.web.app/__/auth/handler`) to `src/auth/client-presets.js` and the dashboard Registered clients
  page. Owner-registered confidential clients now embed their `owner` in the signed `dbamcp_` client
  id (anonymous `/oauth/register` never does); when asked for OIDC scopes (`openid`/`profile`/`device`)
  with no MCP `resource`, `/oauth/authorize` and `/oauth/token` run the OIDC sign-in code flow (with
  optional PKCE S256 when authenticated by `client_secret`, enforcing PKCE whenever sent, billing
  `login` 15 µ$ to the client owner, and serving `/oauth/userinfo`), and `frontend/js/authorize.js`
  renders the OIDC sign-in consent screen. Added unit tests in `src/oauth-clients.test.js` and the
  CI-executed sample `docs/samples/firebase-oidc.mjs` in `scripts/run-samples.mjs`. **Next:** OA4
  MCP Events foundation on the `/mcp/all` gateway.

- **2026-12-02, MCP Events foundation on `/mcp/all` (VX4(c)/OA4).** Added `src/services/mcp-events.js`,
  `src/durable-objects/account/mcp-events.js`, `src/api/gateway-events.js` and `src/gateway-events.test.js`.
  The `/mcp/all` gateway now advertises `capabilities.events` (`{ subscribe: true, refresh: true }`) in
  `initialize`, exposes `server/discover` and `events/list` listing the J7 event types readable by the
  connector's grants (marked `untrustedData: true`), and implements `events/subscribe` (`trust_change`
  100 µ$, up to 8 active subscriptions per connector, public HTTPS callback URL blocklist with OpenAI
  host pinning for ChatGPT's client, Standard Webhooks signed challenge/echo exchange with
  `X-MCP-Subscription-Id`, AES-GCM sealed write-only `whsec_` secrets), `events/refresh` (`renew` 25 µ$)
  and `events/unsubscribe` (free). `deliverMcpEvent` formats bounded ≤ 256 KiB untrusted-data envelopes
  (truncating oversize payloads to a tool reference). Connector revocation cancels its subscriptions
  atomically and AccountDO's alarm prunes expired ones. Subetha outbound fan-out wiring remains on the
  Subetha side. **Next:** OA3 Codex / workspace admin guide and `dba openai usage` / remaining unblocked
  Wave 3 polish.

- **2026-12-02, Codex CLI, `AGENTS.md` snippet and workspace admin guide (VX8/OA3).** Expanded
  `frontend/docs/agents.html` with `#codex-cli` (`codex mcp add`, `codex mcp login`, `config.toml`
  with `enabled_tools`, and direct single-site MCP URLs), `#agents-md` (copy-paste repo snippet),
  and `#workspace-admin` (ChatGPT/Codex workspace RBAC, per-tool toggles, frozen tool-list
  republishing, verified domains, GitHub plugin import and MCP Events revocation cleanup). **Next:**
  Wave 2 operator apps and live checks once vendor registrations (`D23`, `D26`, `D29`, `D32`, `D35`)
  are ready.
