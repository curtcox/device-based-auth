# Vendor integrations: progress log

Progress on [vendor_integrations.md](vendor_integrations.md) (STATUS B17), newest last, with the
decisions made while building (change them there if they turn out wrong).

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
- **2026-11-29, subject claims (VX7).** `require.subject: ["github", …]` (provider ids:
  github, microsoft, google, anthropic, openai) makes the credential carry `sub_<provider>:
  { instance, id, …display }` from the account's linked identity (`packages/verify/src/subjects.js`
  and its Python and Go ports; spec credential.md §3b, evaluation.md §3.6; 7 evaluation and 8
  credential vectors; `src/subjects.test.js`). Verifiers treat the claims as structural: present if
  and only if a grant asks. Decisions: exactly one linked identity per asked provider (409
  `identity_not_linked` / `identity_ambiguous`) rather than a way to pick one; delegates may ask
  only for what the delegating credential carries; workload policies may not ask at all; access
  tokens keep only the claims their remaining grants ask for; unlinking revokes every credential
  carrying the identity (`subject_identities` on the record); the display is frozen at issuance
  (renewal does not refresh it). No new price: one more DO read inside `issue`'s worst case.
- **2026-11-29, SSF receiver (VX7).** `POST /api/v1/ssf/:provider` (PUBLIC, free, RFC 8935
  push; `src/services/ssf.js`, `src/durable-objects/account/identity-signals.js`,
  `src/ssf.test.js`) for any provider whose descriptor has an `ssf` block; Google's names the RISC
  configuration (keys through `configuredJwks` in `src/services/oidc-keys.js`) and the operator
  client ids in `GOOGLE_RISC_AUDIENCES` (unset: 404 `ssf_not_configured`). SETs without `exp` are
  accepted (`verifyJwt` `requireExp: false`) if `iat` is within a day; each event is applied once
  per `jti` (the identity keeps its last 32). Decisions: `sessions-revoked`, `tokens-revoked`,
  `account-credential-change-required` and CAEP `session-revoked`/`credential-change` revoke
  nothing: the identity's memberships stop counting now and credentials that may hold an
  `orgs: true` confirmation must confirm again (`confirmed_until` = now), so offline acceptance ends
  when the current confirmation expires; `account-disabled`/`account-purged` forget the identity's
  memberships (which offboards) and revoke credentials carrying it as a subject, with a notice;
  `account-enabled` is only audited; matching is by issuer + `sub` only, never email; the answer is
  202 with no body whether or not anyone is linked. Not yet: registering the stream with Google
  (needs the operator client, GO1/D35) and dropping stored vendor refresh tokens (none are stored
  until wave 2's sign-in adapters).
- **2026-11-29, inbound assertions (VX6).** `grant_type=…:token-exchange` at `/oauth/token`
  (`src/auth/assertions.js`, `src/api/assertion-exchange.js`, `op_connector_assert`,
  `src/assertion-exchange.test.js`): adapters `entra` (issuer
  `https://login.microsoftonline.com/<tid>/v2.0`, `tid` must match it, `oid` → the microsoft
  identity `{ instance: tid, subject: oid }`; audiences `ENTRA_SSO_AUDIENCES`) and `google` (the
  Workspace add-on's ID tokens, `sub` → the google identity; `GOOGLE_ADDON_AUDIENCES`). The token
  must name an existing linked identity whose account holds a live connector record for the
  requesting client that already reaches `resource`; the answer is that record's connector token
  for 15 minutes, no refresh token. Discovery lists the grant only while some kind is configured.
  Decisions: price `identity_exchange` 20 µ$ (D37 proposal, floor 9; 503 until settled), charged to
  the identity's account; no single-use rule for these vendor tokens (they are the client's own
  bearer tokens, reusable until they expire; each exchange is charged), unlike ID-JAG; the
  issuer is decided before keys are fetched and keys come only from that issuer's discovery.
  Not yet: Claude ID-JAG (`jwt-bearer`, `typ oauth-id-jag+jwt`, registered EMA issuers, email
  matching, a replay DO; AN10), and the operator registrations that make the audiences real
  (MS1, GO1/GO8).
- **2026-11-29, ID-JAG (VX6, AN10).** `/api/v1/assertion-issuers` (registry index `asi:` keeps
  an issuer on one account; trust_change; security notice) and `grant_type=…:jwt-bearer` at
  `/oauth/token` (`src/auth/id-jag.js`, `exchangeIdJag`, `op_jag_exchange`): the issuer is looked
  up before any key is fetched, keys only from its discovery, `typ oauth-id-jag+jwt`, `aud` DBA's
  issuer, `client_id` the requesting client, `sub`/`jti`/verified `email`, ≤ 1 hour, 60 s skew;
  the email must be the account's verified address (case-insensitive), the `jti` is used once
  (`jagjti:` rows pruned by the alarm), and the client's live record must already reach the
  resource (request or `resource` claim; they must agree). 15-minute token, no refresh;
  `identity_exchange` (now 5 rows worst case, floor 12). Decisions: issuers are exact plain https
  URLs as the assertions write them (a differently cased host is refused rather than normalised);
  `kind` `claude` for `identity.anthropic.com/issuers/…`, otherwise `idp`; both match by email
  (AN10) rather than a linked identity, since EMA setup is the link. Not yet: the express admin
  setup (`ema_issuer:manage` scope for Claude's client, `ema_setup_endpoint`). Note:
  `frontend/llms-full.txt` is at 159.6 of 160 KiB; the next addition needs it split (done
  2026-11-30).
- **2026-11-30, EMA express setup (VX6, AN10).** Scope `ema_issuer:manage` (`EMA_SCOPE` in
  `src/auth/scopes.js`; not a USER_SCOPE, so no API key, device grant or other client can hold it):
  `mcpScopes` accepts it only for Claude's known CIMD client at its exact pinned redirect, on DBA's
  own `/mcp` resource (never a connector site); the consent page describes it only to Claude.
  `PUT /api/v1/ema/issuer { ema_issuer }` (access `EMA_SCOPE`: an OAuth token carrying it;
  `trust_change`, D37) registers a Claude issuer (`identity.anthropic.com/issuers/…`) exactly as
  `POST /assertion-issuers` does (one account per issuer, 409 `issuer_registered_elsewhere`,
  security notice); discovery advertises `ema_setup_endpoint` and the scope
  (`src/ema-setup.test.js`). Decisions: no recent-sign-in check at the PUT, since the consent that
  granted the scope required one; only Claude issuers here (a customer IdP goes through the
  dashboard); idempotent and free when the issuer is already this account's. Also:
  `frontend/llms-full.txt` reached its limit, so the pricing sheet moved to its own generated
  `frontend/llms-pricing.txt` (llms-full links to it), 160 → 139 KiB.
- **2026-11-30, gateway and agent keys (VX8, VX9).** `POST /mcp/all` (`src/api/gateway.js`,
  `src/services/gateway.js`, `src/gateway.test.js`): tools are the sites' own, flat
  (`<namespace>_<name>`), generated into `src/services/gateway-tools.js` from `spec/tools/` by
  `scripts/generate-gateway-tools.mjs` (docs:generate; drift-tested), plus `explain_setup`. Callers
  are connector records: an OAuth access token for resource `/mcp/all` (the consent names actions on
  every site; `exact`, so the gateway's consent can narrow a site too; refresh slot `gateway` on
  the record), or an agent key. A site tool charges `gateway_call` (20 µ$, D37 proposal, floor 7;
  503 until settled) before a 5-minute single-site connector token is minted and one JSON-RPC
  `tools/call` goes to the site's MCP URL (JSON or SSE answers; over 120,000 characters, non-2xx
  and timeouts become tool errors, the charge stands); `tools/list` and `explain_setup` cost a
  read; `initialize`/`ping` check only the token. Agent keys `dbag_` (`/api/v1/agent-keys`):
  their own connector record (`agent_key.hash`, status index, `issue` price, 1–90 days, default
  30; renew at the `renew` price; revoke with the credential), at most 25 live, refused at any
  route but the gateway. `GET /api/v1/gateway/policy?host=managed-agents|responses|codex`
  generates permission policies from annotations. Decisions: the gateway authenticates its own
  callers (PUBLIC route) so its tokens never act as API keys; agent keys are opaque HMAC tokens
  checked against the record rather than long-lived bearer JWTs the sites would accept offline,
  so the sites taking them directly is a sibling pass (introspection or exchange) still to
  design. Not yet: `quote_plan` and `joined_balances` composites (joined_balances done below), MCP tasks for long calls, the
  four plugin builds, vault and Codex network-secret recipes (docs samples), CLI `dba agent-key`.
- **2026-11-30, plugin builds (VX8, AN4/OA3/MS7/GO7).** Source in `packages/plugin/`
  (`plugin.json`, five host-neutral skills: connect-the-sites, balances-and-spend,
  schedule-with-cronly, notify-with-subetha, give-an-agent-access); `scripts/build-plugins.mjs`
  (in docs:generate) writes `packages/plugin/dist/{claude,openai,microsoft,google}`;
  `scripts/plugin-builds.test.js` checks drift, skill names and descriptions, that every tool a
  skill names exists in the gateway's list, no hooks, and the server URLs. Claude: only the gateway
  (owner, 2026-11-30: listing each site's server too offered every tool twice). ChatGPT/Codex:
  only the gateway (one remote server per plugin).
  Microsoft 365: unified manifest 1.30, declarative agent v1.6 (instructions: the first skill in
  full, the others by name, ≤ 8,000 characters), plugin manifest v2.4 with the gateway as a
  `RemoteMCPServer` action, generated icons (stored-deflate PNGs so the bytes never depend on the
  zlib version). Google: Antigravity `mcp_config.json` and a Gemini CLI extension (`GEMINI.md` from
  the skills, one TOML command per skill). Antigravity added as a known CIMD client. Decisions:
  skills carry no code samples (the docs-samples rule would need them executed) and describe tools
  by their gateway names with a host note for the unprefixed site names; hashbin is described only
  through its balance tool, since its catalog has nothing else yet; the vendor manifests follow
  the plans' field names but have not been through the vendors' validators (README says so);
  `agentSkills` in the Microsoft manifest is left out until its shape is checked. Not yet:
  publishing (a public plugin repository, the marketplaces and directories: VX15),
  `scripts/publish-skills.mjs`, the Teams OAuth registration id, the MCPB desktop extension, MCP
  Apps, a dashboard form for agent keys.
- **2026-11-30, agent keys in the dashboard (VX9).** The API keys page gains an Agent keys
  section (`frontend/js/dashboard-agent-keys.js`): pick site actions from each site's catalog
  (service reads preselected, sign-in never offered), 1–90 days, the key shown once with the
  gateway URL; renew and revoke per key (revoke is the credential's DELETE). E2E in
  `frontend/tests/dashboard.spec.js` checks the key is refused as a bearer at the API.
  Decision: no `dba agent-key` CLI command, since creating one needs a recent dashboard sign-in
  and listing is already `GET /api/v1/agent-keys`.
- **2026-11-30, `joined_balances` on the gateway (VX8, AN3).** A composite tool
  (`balanceTools`, `joinedBalances` in `src/services/gateway.js`): every reached site's own
  `balance` tool the record has every scope for, called in parallel, with `not_asked` naming the
  others and why (not connected, no balance tool, not granted). Priced as a read plus one
  `gateway_call` per site asked, charged together before any call (no new operation, so no new
  counts). subetha has no balance tool in its catalog, so it is always `not_asked`. The
  balances-and-spend skill names it. Decision: `quote_plan` is not built, because the sites' MCP
  tools have no common dry-run argument (only subetha's `estimate_cost` and cronly's `quote`); it
  waits on a J8 convention for dry runs over MCP.
- **2026-11-30, model broker core with the link payer (VX10, AN7 link part).**
  `POST /api/v1/claude/messages` (`src/api/broker.js`, `src/services/broker.js`,
  `op_broker_token` in `account/links.js`, `src/broker.test.js`): Anthropic's Messages body plus
  an optional `link`; the account's live Anthropic link (the one named, else the only one that
  serves the family; 402 `no_payer` with `payers_tried`, 409 `link_required`) mints its cached
  vendor token and the call goes to `api.anthropic.com` with it; the answer is Anthropic's,
  streamed when asked, with `DBA-Payer`, `DBA-Link`, `DBA-Cost-Microdollars`; vendor errors in the
  VX1 shape (`anthropic_<status>`; the link's 401/403 become 502). One charge, `broker_fee`
  (20 µ$ D37 proposal, floor 12; 503 until settled), which covers the link token, so the call is
  not also charged `link_token`; refusals before the vendor call cost nothing, the fee stands once
  the vendor is called. Families are data (`FAMILIES`: vendor, forbidden members, routes per link
  provider), so OpenAI, Gemini, Foundry and Vertex are table rows. Decisions: no new grant
  vocabulary yet; access is a new DBA scope `models:invoke` (action `dba:models:invoke`), whose
  `resources` name models as `<family>/<model>` globs (checked in the handler, since the router's
  scope check has no resource, so the route is declared AUTHENTICATED); the plan's grant fields
  (`models`, `max_tokens`, `tools`, `billing`) wait until a second payer needs them, and until then
  `tools`, `tool_choice`, `mcp_servers`, `container` and `metadata` are refused and `max_tokens`
  is capped at 64,000; the `anthropic-version` header is passed through, `anthropic-beta` is not.
  Not yet: the `balance` and `linked` payers (wave 2, D26), the per-account HMAC end-user id
  (operator-paid only), Foundry and Vertex routes, the OpenAI and Gemini families, the broker
  ledger's token counts (the vendor bills the user's own organization on a link), cronly `ai`
  and `agent_session`, spend rows.
- **2026-11-30, Claude on Vertex AI in the broker (VX10, GO13 link part).** A second route in
  `FAMILIES.claude`: a Google link with the `vertex` operation and `target.project_id` and
  `region` serves Claude (`rawPredict`/`streamRawPredict` at `<region>-aiplatform.googleapis.com`,
  `global` at `aiplatform.googleapis.com`; the model moves into the URL and `anthropic_version:
  vertex-2023-10-16` into the body); vendor errors are `google_<status>`. Routes gained
  `serves(link)`, `url(paid, body)` and `body(body)`. Not yet: Foundry (Azure link), whose
  endpoint is per resource and needs a target field the Azure link does not have yet.
- **2026-11-30, OpenAI family and Foundry in the broker (VX10; OA7, MS11 link parts).**
  `POST /api/v1/openai/responses`: OpenAI's Responses body through an OpenAI link (flag
  `openai_wif`) or an Azure link; `max_output_tokens` 1–64,000; `store` forced false (an explicit
  `store: true` is refused, and so are `conversation`, `previous_response_id`, `background`,
  `prompt`, `tools`, `tool_choice`, `user` and a caller's own `safety_identifier`);
  `safety_identifier` is `vendorUserId` (HMAC of the account under `TOKEN_SIGNING_KEY`, label per
  provider), stable per account and unlinkable across providers. Azure links gain an optional
  `target.foundry_resource`; with it, `foundry` links serve Claude at
  `<resource>.services.ai.azure.com/anthropic/v1/messages` and Azure OpenAI at
  `<resource>.openai.azure.com/openai/v1/responses` (`model` is the deployment name; errors
  `microsoft_<status>`). The `foundry` token scope is now `https://ai.azure.com/.default`
  (MS §16.1; unverified until the live check). Same `broker_fee`. Families gained `prepare` and
  `tokenField`. Not yet: background responses on
  links (needs the retrieve/cancel routes), the operator and Linked-billing payers.
- **2026-11-30, Gemini in the broker (VX10, GO13 link part).** `POST /api/v1/gemini/generate`:
  Vertex AI's `generateContent` body plus the broker's own `model` and `stream`, which move into
  the URL (`:generateContent` or `:streamGenerateContent?alt=sse`) through a Google link naming
  `project_id` and `region`; `generationConfig.maxOutputTokens` 1–64,000 is required; `tools`,
  `toolConfig`, `cachedContent` and `labels` are refused. All three families (claude, openai,
  gemini) now have a link route; the operator (`balance`) and Linked-billing payers wait on D37
  and the registrations (wave 2).
- **2026-11-30, shared origins for vendor hosts (VX13).** `SHARED_ORIGIN_SUFFIXES` gains
  `sharepoint.com` (SPFx web parts share the tenant's origin, MS9) and `googleusercontent.com`
  (Apps Script HTML, GO8); frame release 1.2 (`frontend/frame/v1.2/`) carries the list, and the
  approval page, which imports the Worker's copy, warns for them at once on every release.
  `github.io` was already there. Claude and ChatGPT artifact/app sandbox hosts are not listed
  yet: whether they can embed the frame at all is unchecked (live check), and approvals stay on
  devicebasedauth.org either way (VX13's rule). Not yet: VX13's Web Bot Auth verifier and sensitive-action list (wave 3).
- **2026-11-30, Web Bot Auth verifier (VX13, VX14 vectors).** `verifyWebBotAuth` in
  `packages/verify` (`web-bot-auth.js`), `verify_web_bot_auth` in Python and `VerifyWebBotAuth` in
  Go pass `spec/vectors/web-bot-auth.json` (22 cases, written by
  `scripts/generate-web-bot-auth-vectors.mjs` from the JS reference with TEST-ONLY Ed25519 keys).
  RFC 9421 with the web-bot-auth profile: label tagged `web-bot-auth`, Ed25519 only, `created` and
  `expires` at most a day apart (60 s skew), `@authority` always covered and `signature-agent`
  covered when sent, `keyid` the RFC 7638 thumbprint of a key in the agent's directory. Covered
  components: `@method`, `@authority`, `@scheme`, `@path`, `@query` and header fields (no
  component parameters except `key` on `signature-agent`, no `@target-uri`). `Signature-Agent` may
  be an item (`"https://chatgpt.com"`) or a dictionary (`g="https://agent.bot.goog"`, covered as
  `"signature-agent";key="g"`, the form the Google plan §15.3 records); the agent is the covered value.
  Directories are data (fetching and caching them is the caller's job); known agents are
  `https://chatgpt.com` and `https://agent.bot.goog`, the latter from the Google plan and not yet
  checked against a live request. Nonce replay is the caller's (the nonce is returned). Also:
  `scripts/verify-production.mjs` now retries the deployed-commit check (2 minutes) and the frame
  integrity check, which failed three deploys while the edge still served the previous version.
- **2026-11-30, agent traffic on DBA (VX13, OA §13.3, GO §15.3).** `src/services/agent-traffic.js`:
  `SENSITIVE_ROUTES` (approving enrollments, step-ups, gate requests and links, group answers and
  sign-ins; OAuth consent; issuing credentials, joined credentials and enrollment tokens; API and
  agent keys; links, trust policies, assertion issuers, EMA; audiences; gates and sign-in gates;
  recovery, recovery codes, email, Clerk link, account settings, push subscriptions) answer 403
  `agent_not_allowed` ("do it yourself on your own device") to any request with Web Bot Auth
  headers (`Signature-Agent`, or a `Signature-Input` tagged `web-bot-auth`) or a Cloudflare
  `verifiedBotCategory`, whether or not the signature verifies, so refusing fetches nothing.
  `POST /api/v1/payments/checkout` from an agent: at most $50 started per 24 hours (the OA §13.3
  proposal; abandoned checkouts count), audit row `deposit.agent_started` naming the claimed agent
  (known agents only), a push notice at once, and `metadata.agent` on the Stripe session.
  Unsigned agent browsers look like any browser and are not caught. Not yet: the
  same rule on hashbin, cronly and subetha (their repos); whether ChatGPT's cloud browser signs
  the page's own fetch() calls as well as navigations (live check).
- **2026-11-30, provenance statements (VX12, VX14 vectors).** `spec/provenance.md`: a
  `dba-provenance+jwt` JWS by the issuer key with `aud` (the site), `sub` (the publishing account),
  `jti` (`prv_…`), `iat` (no expiry), `content` (`sha256`, optional `size` and `media_type`) and
  `source` (`kind`, `asserted_by` publisher|workload|proxy, and the kind's members; nothing else
  allowed). Kinds: `upload`, `github.commit|release|gist|actions`, `claude.artifact|file`,
  `chatgpt.work|site`, `codex`, `microsoft.onedrive|sharepoint|word|excel|powerpoint`,
  `google.drive|docs|sheets|slides|photos`, `google.ai_studio`, `gemini.canvas`, each with what
  made it ("Made with Claude"). `verifyProvenance` / `verify_provenance` / `VerifyProvenance` pass
  `spec/vectors/provenance.json` (25 cases, signed once by `scripts/generate-provenance-vectors.mjs`
  with the TEST-ONLY issuer key of credentials.json). `POST /api/v1/provenance` (scope
  `provenance:sign`, new first-party action, seed v9) signs publisher-asserted statements;
  `provenance_sign` 10 µ$ (floor 7), D37 proposal, so 503 `prices_pending` in production. Not yet:
  `proxy` statements (wait on the GH1 proxy and the vendor import paths), hashbin showing and storing them (its repo), the
  source adapters, sync, living documents and enhance.
- **2026-11-30, workload-asserted provenance (VX12, GH5 Actions path).** A GitHub Actions workload
  credential (DPoP) may call `POST /api/v1/provenance` with `site` and `content` only: DBA signs a
  `github.actions` statement, `asserted_by: "workload"`, from the credential's verified `wl.github`
  claim, for one of its audiences (`wrong_audience` otherwise), charged to the policy owner. The
  route is now `AUTHENTICATED` with the scope check in the handler. Not yet: `hashbin-publish`
  asking for it (dba-actions repo) and hashbin storing it.
- **2026-11-30, audit rows name the agent (VX13).** `src/utils/request-context.js`
  (AsyncLocalStorage): the Worker runs an agent's request with its name as `via`, `rpc()` sends it
  as `DBA-Via`, AccountDO runs the operation in that context and `audit()` adds `via` ("ChatGPT
  agent", "Google agent", "an agent browser") to every row the operation writes. The dashboard's
  audit trail shows it with the other details. Other Durable Objects keep no audit rows.
- **2026-11-30, background responses in the broker (VX10; OA7, MS11 link parts).** OpenAI's
  `background: true` is now allowed on `POST /api/v1/openai/responses` (OpenAI and Azure OpenAI
  links): `store` is set true for it alone (OpenAI requires it; the response is kept in the link
  owner's own organization, never operator-paid, so VX10's retention rule holds), an explicit
  `store` must match, and background responses are not streamed. AccountDO remembers which link
  and model made each one (`brsp:<id>`, 30 days, as long as OpenAI keeps it; each save drops at
  most one expired row); `GET /api/v1/openai/responses/:id`, `POST …/:id/cancel` and `DELETE
  …/:id` go through that link under the same model grant (`model_not_granted` otherwise), each
  one `broker_fee`; an unknown, other account's or expired id is 404 `response_not_found` before
  any charge, and a delete forgets the row. `broker_fee` counts rose to cover the extra
  operations (floor 12 → 16, still under the 20 µ$ proposal). Not yet: live checks against
  OpenAI and Azure.
- **2026-11-30, Provider links page and spend rows (VX2 UI, VX10 spend rows).** The dashboard
  had no page for links, though link alerts point at `#links`: `frontend/js/dashboard-links.js`
  lists each link (status, vendor target, errors, verified and next-check times, setup snippets
  with copy buttons), verifies and deletes it, and creates one from a per-provider form (Google
  Cloud, Azure, Anthropic, OpenAI; kinds and target fields). AccountDO keeps one `lspend:<link>`
  row per link (UTC month, µ$, calls, link_token and broker_fee counts), written in the same
  transaction as each paid token, and `GET /api/v1/links` returns it as `spend_month`; the page
  shows it per link and in total. It is DBA's fees only: the vendor bills its usage to the
  owner's organization, and vendor-side cost (Anthropic usage API, Azure Cost Management, Google
  budgets) is not read yet. `link_token` and `broker_fee` counts gained the row (floors 13 and
  18, under the 20 µ$ proposals). Playwright: `frontend/tests/links.spec.js`. Not yet: proxy and
  event spend (no VX3 proxy yet), vendor-side cost, consent status for operator apps (wave 2).
- **2026-11-30, workload credentials in the verifiers (VX5, VX14 vectors).** `isWorkload` /
  `is_workload` / `IsWorkload` (a verified credential with a `wl` claim or device kind
  `workload`) and a verifier option `refuseWorkloads` / `refuse_workloads` / `RefuseWorkloads`
  that refuses them with 403 `workload_not_accepted`, for sites that reserve their actions for
  people (credential.md §6c's "MAY refuse"); `createSiteAuth` passes it through. Three credential
  vectors (a GitHub Actions workload credential, its bearer access-token form, and an ordinary
  device credential) carry a `workload` answer every runner checks. Tested against a real bearer
  exchange in `src/workload-trust.test.js`. Google-kind (`wl.google`) vectors wait on a Google
  exchange case worth freezing.
- **2026-11-30, live-check runbook (VX14).** `docs/ops/live-checks.md` turns the vendor plans'
  owner checks into ordered steps with expected results and the open question each settles.
  Runnable now (not D37-priced): Claude connecting to `/mcp`, agent browsers against the
  sensitive-action rule (does ChatGPT sign the page's `fetch()` calls; is Google's agent
  `agent.bot.goog`), the frame in vendor sandboxes. After D37: Google and Azure links with Vertex
  and Foundry (including the refused probe, the `foundry` scope and Azure background responses),
  Anthropic and OpenAI links once their flags can be on, `setup-dba` with workload provenance,
  EMA and the gateway. None has been run yet.
- **2026-11-30, resuming background streams (VX10) and a Google workload vector (VX14).**
  `GET /api/v1/openai/responses/:id?stream=true&starting_after=N` forwards just those two
  parameters (checked before any charge) and passes the vendor's event stream through; one
  `broker_fee`. A `wl.google` workload credential joins the credential vectors (`workload: true`
  in all three runners).
- **2026-11-30, live checks of client registration (VX6, live-checks §1.1, protocol part).**
  Against production: the 401 on `/mcp` names its resource metadata, the authorization server
  advertises CIMD, DCR and S256, and DCR registers a loopback public client. The vendors' live
  documents found three problems, fixed: **ChatGPT's** (`https://chatgpt.com/oauth/client.json`)
  names `token_endpoint_auth_method: private_key_jwt` (RS256, `jwks_uri`) with `none` also
  supported, and DBA refused it (`invalid_client`), so ChatGPT could not connect at all; a document
  listing `none` among its supported methods is now a public client (its assertion is ignored,
  PKCE binds the code). **Claude Code** now has a document
  (`https://claude.ai/oauth/claude-code-client-metadata`, loopback redirects) and was shown as an
  unknown app; the known client pins it. **The dba CLI's** document
  (`/clients/dba-cli.json`), named by its known-client entry, was a 404; it is now published.
  Claude's (`mcp-oauth-client-metadata`) and Antigravity's matched. After the deploy, ChatGPT and
  Claude Code are known clients in production; the dba CLI's document still failed because a Worker
  cannot fetch its own origin, so DBA's own documents now come from its static assets. Claude
  artifacts cannot embed the frame at all (the artifact sandbox refuses other sites' iframes, per
  the Artifact runtime's rules), so they link out to devicebasedauth.org as VX13 requires, and no
  shared-origin entry is needed for them. Not checked yet: the signed-in
  half (consent, token, tools) with a real client, and verifying ChatGPT's `private_key_jwt`
  assertion against its JWKS, which would prove the token request is ChatGPT's.
- **2026-11-30, registered clients (VX6; MS §10.1, GO §11–§12).** The Clients page the
  confidential-clients entry left open, as a section of the dashboard's API keys page
  (`frontend/js/dashboard-oauth-clients.js`): pick a product (Teams Developer Portal, Copilot
  Studio manual, Power Platform connector, Gemini Enterprise, Looker Studio connector, or Other),
  and DBA registers a confidential client and shows its id, secret (once) and the endpoints and
  resources to paste. `src/auth/client-presets.js` holds each product's redirect (exact, or a
  prefix ending in the product's own id), all `verified: false` until live-checks §1.4 runs;
  Other takes any https redirect, as DCR does. `GET/POST/DELETE /api/v1/oauth-clients` (SESSION,
  free; `src/api/oauth-clients.js`, `src/oauth-clients.test.js`) call the same `issueClient` as
  `/oauth/register`, so the stateless-client decision holds: the account keeps a memo (`ocl:<id>`,
  at most 20; never the secret or its digest) that the list shows with this account's live
  connection for the client; forgetting it leaves the client working, and a lost secret is
  replaced by registering again. Not yet: the live checks; the Power Platform connector
  definitions themselves (MS8) and the Microsoft 365 app package naming a registered client.
- **2026-11-30, `dba claude vault add` (VX9, AN5 §8.1).** The Managed Agents vault recipe as a
  CLI command (`packages/cli/vault.js`, `commands/claude.js`, `vault.test.js`). Decision: each
  vault registers its own public DCR client ("Managed Agents vault vlt_…", loopback redirect)
  rather than using the dba CLI's CIMD client, because connector records are one per client: a
  shared client would merge every vault (and the CLI's other uses) into one record, so none could
  be revoked alone. The command opens the consent page, takes the code on 127.0.0.1 (state and
  RFC 9207 `iss` checked), redeems it, and creates an `mcp_oauth` credential with
  `client.beta.vaults.credentials.create` from `@anthropic-ai/sdk` 1.15 (now an optional
  dependency of the CLI, so the lockfile has it; the owner's own Anthropic login, never sent to
  DBA): refresh at DBA's token endpoint with `token_endpoint_auth: none`, `resource` and the
  granted `scope` (DBA rotates the refresh token; tested as Anthropic sends it). `--print` writes
  the credential instead. Smoke-tested against `dev:local` with `--print`. Not yet: a live run
  with a real vault and session (live-checks §2.5 now names it); the Codex network-secret guide.
- **2026-11-30, agent-key caps and the hosted-agents guide (VX9; AN5 §8.1, OA §9.4).** Agent
  keys take `monthly_cap_microdollars` (create, or change on renewal; null: none): every gateway
  charge the key causes in a UTC month counts, checked and counted in the same transaction as the
  charge (`op_connector_gateway`; `joined_balances`' per-site charge now goes through it too), and
  at the cap tools answer `agent_key_cap_reached` (402) as a tool error, tools/list as a JSON-RPC
  error, with nothing charged. The dashboard sets the cap in dollars and shows each key's month
  spend. A capped call writes the record (one row, within `gateway_call`'s counts). New page
  `frontend/docs/agents.html`: which way each host connects (Managed Agents vault via `dba claude
  vault add`; Codex cloud network secret `DBA_AGENT_KEY` with `bearer_token_env_var`; OAuth for
  local clients), its code from the CI-executed `docs/samples/agent-key.sh` (key with a cap, Codex
  config, `?host=codex` policy, the gateway call, the refusal at the cap). Not yet: a live Codex
  cloud run (the network-secret details are from OpenAI's documentation as read on 2026-11-29).
- **2026-11-30, step-up scope challenges (VX6, MCP "scope challenge handling").** `/mcp`: an
  OAuth client calling a tool whose route scope it lacks gets 403 `WWW-Authenticate: Bearer
  error="insufficient_scope", scope="<granted> <needed>", resource_metadata=…` before any work
  (`src/auth/step-up.js`; `toolScope` shared with the catalog); API keys keep the tool error, since
  they cannot re-authorize. The gateway checks a site tool's actions against the connector record
  inside `op_connector_gateway`, before the charge (it used to charge and let the site refuse):
  OAuth clients get the same challenge for the gateway resource; agent keys a tool error naming
  `missing`; an action no connection can hold (subetha's `topics`, which needs a SubEtha API token)
  a tool error saying so. Found and fixed on the way: the gateway catalog doubled subetha's
  namespace (`subetha:subetha:publish`) because subetha's own catalog already prefixes it
  (`scripts/gateway-tools.mjs`). Not yet: whether Claude, ChatGPT and Codex act on the challenge
  (live-checks §1.1).
- **2026-11-30, private_key_jwt for CIMD clients (VX6; ChatGPT).** ChatGPT's live document
  names RS256 and `https://chatgpt.com/oauth/jwks.json` (one RSA key, `kid`, max-age 300) with
  `none` also supported. DBA now verifies an assertion when one is sent
  (`src/auth/client-assertion.js`, RFC 7523: iss = sub = client_id, aud the token endpoint or the
  issuer, exp at most an hour ahead, the document's alg, key by kid from a key set on the
  document's own host, cached by max-age with one refetch a minute for an unknown kid) and refuses
  a bad one with 401 `invalid_client` before the code is spent (it used to ignore any assertion).
  Decision: a refresh token issued with a verified assertion carries `k` and is refused without one
  afterwards; that makes ChatGPT's stable (non-rotating) refresh tokens useless to anyone without
  ChatGPT's key. Clients that send none are unchanged, and tokens issued before stay unbound. This
  is the one place the token endpoint fetches (only when an assertion is sent). No jti replay cache
  (an assertion lives at most an hour). Discovery does not list `private_key_jwt` yet, on purpose:
  ChatGPT may start sending assertions once it does, and a mismatch would break every ChatGPT
  connection, so it is added only after a live check shows a real assertion verifies (log one
  from the Worker first). Not yet: that check (live-checks §1.1).
- **Next (VX7)**: G6 roster adapters (wave 2). **Next (VX6/AN10, VX8)**: live round trips with
  Claude (EMA, the gateway); validating the plugin builds with each vendor's tools.
- **Next (other)**: a live round trip with Claude; a live `setup-dba` run; the sibling half of the
  wave-0 proof once J9 exists.
