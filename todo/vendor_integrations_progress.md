# Vendor integrations: progress log

Progress on [vendor_integrations.md](vendor_integrations.md) (STATUS B17), newest last, with the
decisions made while building (change them there if they turn out wrong).

Earlier entries: [2026-11-29](vendor_integrations_progress_2026-11-29.md) (wave 0 and start of wave 1), [2026-11-30](vendor_integrations_progress_2026-11-30.md) (wave 1 in DBA), [2026-12-01](vendor_integrations_progress_2026-12-01.md) (wave-0 proof, D37, link caps/events, VX10 site features), [2026-12-02, first part](vendor_integrations_progress_2026-12-02.md) (plugins, broker limits, workload trust, MCP), [2026-12-02, second part](vendor_integrations_progress_2026-12-02b.md) (VX3 core and adapters, routes and watches, imports, operator payers, workspace links).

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
- **Media in operator-paid calls (2026-12-03, VX10 `balance`).** Operator-paid calls now take
  inline images and documents (`src/services/operator-media.js`): Claude base64 JPEG/PNG/GIF/WebP
  images (also in tool results), base64 PDFs and plain-text documents; OpenAI `input_image` as a
  base64 `data:` URL; Gemini `inlineData` images, PDFs and plain text. Such a call is held by the
  vendor's own free token count in the operator's organization (Anthropic `messages/count_tokens`,
  OpenAI `responses/input_tokens`, Vertex `:countTokens`, sent only the members each takes) plus
  the usual 4096-token overhead, instead of its bytes, and pays `operator_media` (4 µ$, its floor)
  with `broker_fee`. **Decisions:** media by URL or vendor file id stays refused (the vendor would
  read bytes DBA never saw); OpenAI files are refused (OpenAI's moderation cannot read them) and
  each OpenAI image is screened by its own moderation request (at most four images; 20 media items
  for Claude and Gemini, 400 `too_much_media`); a count the vendor cannot give is 503
  `token_count_unavailable` and a content it refuses to read 400 `media_refused`, both before any
  charge. Tests: `src/broker-operator-media.test.js`. Not tried against real vendors (the
  operator payer is off until D26/D29/D35); the counting endpoints' shapes are a live check.
- **GitHub secret scanning (2026-12-03, GH8; DBA side).** `POST /api/v1/github/secret-scanning`
  (`src/services/secret-scanning.js`, flag `github_secret_scanning`, on in local dev only) checks
  GitHub's ECDSA P-256 signature over the raw body (keys from
  `api.github.com/meta/public_keys/secret_scanning`, cached an hour, refetched at most once a minute
  for an unknown identifier), revokes leaked `dbak_` API keys, `dbae_` enrollment tokens and `dbag_`
  agent keys in their accounts (AccountDO `leaked-key`: digest compared, audit `key.leaked`, an
  alert naming the GitHub URL) and forwards `hbk_`/`hba_`, `crk_`/`tk_` and `se_` keys to their
  sites as `leaked-keys+jwt` notices signed with DBA's issuer key, 50 a request
  (`packages/verify` `signLeakedKeys`/`verifyLeakedKeys`, [spec/leaked-keys.md](../spec/leaked-keys.md)).
  GitHub gets `{ token_hash, token_type, label }` per secret judged. **Decisions:** the response
  names secrets by SHA-256 hex, never raw; a secret whose site cannot answer, or whose account
  cannot be reached, is left unjudged so GitHub reports it again; an already revoked key is still
  `true_positive`; an expired enrollment token verifies as nothing (`false_positive`); hashbin's
  real prefixes are `hbk_`/`hba_` (the plan said `hb_live_`); free, operator cost (pricing doc).
  Tests: `src/secret-scanning.test.js`, `packages/verify/src/leaked-keys.test.js`. Siblings'
  routes built the same day: hashbin `POST /api/dba/leaked-keys` (hashbin 7382cc9; a leaked
  admin key also raises a critical alert), cronly `POST /api/dba/leaked-keys` (cronly c7713eb; API
  keys and trigger tokens) and subetha `POST /v1/dba/leaked-keys` (subetha 623ea97; `credential.revoked`
  site event); each verifies the notice against DBA's JWKS for its own audience. **Left:**
  checksummed `tk_`/`se_` keys before enrolment; enrolment with GitHub (D23).
- **GitHub in discovery (2026-12-03, GH9).** DBA's entry in `/.well-known/dba-site.json` and
  `dba-sites.json` gains `github: { app_slug, install_url, oidc_audience, actions_repo }`
  (`src/services/site-discovery.js`): the App slug from `GITHUB_APP_SLUG` and its install URL (both
  `null` until registered, D23), DBA's issuer as the Actions OIDC audience, `curtcox/dba-actions`.
  Test: `src/services/site-discovery.test.js`.
- **Dev containers, agent configuration and docs (2026-12-03, GH9).** dba-actions `caa9dd8`:
  `features/src/dba` dev container feature installs the CLI from a pinned commit with
  `DBA_KEY_STORE=file` (tested against a local repository by `test/feature.test.sh` in CI; not yet
  published to GHCR, which is `devcontainer features publish`, owner). DBA `.devcontainer/` clones
  the three siblings beside the checkout and installs their dependencies for `npm run dev:joined`
  (not yet run in a real codespace). `frontend/docs/github.html` "Building with GitHub" covers
  Actions, provenance, leaked keys, codespaces as short-lived devices, the Copilot coding agent's
  MCP configuration with an agent key, and discovery; llms.txt has a GitHub section. **Left
  (GH9):** template repositories (they need new GitHub repositories, owner), GHCR publication,
  Marketplace listings (D23). Siblings' llms.txt GitHub sections: hashbin `99f509e`, cronly
  `0aa3779`, subetha `2a759e8` (generated from `apps/site/build.mjs`).
