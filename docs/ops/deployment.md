# Deploying devicebasedauth.org (owner steps)

Everything below needs dashboard or credential access, so only the project owner can do it
(task L9). Code-side checks (`scripts/check-deployment-secrets.mjs`, `scripts/verify-production.mjs`)
run in `.github/workflows/deploy.yml`.

**Production state.** §1–§5 are done: production is live, every push to `main` that passes CI deploys
([how](#how-a-push-is-deployed)), and
payments were open on DBA's own Stripe Checkout until 2026-12-09, when money moved to tally (§4).
Left (task L9, L14): tally's own deploy and DBA's service key (§4), a first real payment, the
post-deploy checks in §3 and §4, and §6. The steps stay written
for a fresh deploy (a new account, or rebuilding after a loss).

## How a push is deployed

`ci.yml` runs its jobs side by side, and its last one calls `deploy.yml` once the jobs that test the
service have passed: unit tests and lint, samples and docs examples, conformance, browser tests, and the
four sites together. Jobs about the published packages, client plugins and the iOS sample don't hold
a deploy. One CI run at a time per branch, with only the newest push waiting, keeps an older commit
from being deployed over a newer one; a push replaced while waiting shows as cancelled, and the
newer run covers it. A push that changes only the task list runs neither.

When production is broken and waiting costs more than it saves, deploy `main` by hand. This runs
only lint, the size and price checks and the unit tests first:

```bash
gh workflow run deploy.yml --ref main
```

## How configuration reaches the Worker

| Where | What |
|-------|------|
| `wrangler.toml` `[vars]` | `ENVIRONMENT`, `APP_ORIGIN`, `ISSUER`, `STATUS_ORIGIN`, `APP_AUDIENCE`, `STATUS_SHARDS`, `WORKER_NAME` |
| `wrangler.toml` bindings | Durable Objects `ACCOUNTS`, `STATUS`, `REGISTRY`, `ENROLLMENTS`, `SAFETY`; R2 `STATUS_BUCKET` (`dba-status-prod`); rate limit `PUBLIC_LIMITER`; static assets `ASSETS`; hourly cron `7 * * * *` |
| GitHub secrets and variables (environment `production`) | Mapped to Worker names in the `env` of `deploy.yml`'s steps that use them (mostly by dropping the `DBA_` prefix) and pushed by `scripts/push-worker-secrets.mjs` with `wrangler secret bulk` on every deploy |

GitHub name → Worker name (S = secret, V = variable; **required** ones are checked by
`check-deployment-secrets.mjs` before anything changes):

| GitHub | Worker | Section |
|--------|--------|---------|
| S `CLOUDFLARE_API_TOKEN` (**required**, deploy only) | — | §1 |
| S `CLOUDFLARE_ACCOUNT_ID` (**required**) | `CLOUDFLARE_ACCOUNT_ID` | §1 |
| S `CLOUDFLARE_ANALYTICS_TOKEN` | `CLOUDFLARE_ANALYTICS_TOKEN` | §1 |
| V `DBA_DO_NAMESPACES` (fallback only; the deploy looks them up) | `COST_SAFETY_DO_NAMESPACES` | §1 |
| S `DBA_ISSUER_KEYS` (**required**) | `ISSUER_KEYS` | §2 |
| S `DBA_TOKEN_SIGNING_KEY` (**required**) | `TOKEN_SIGNING_KEY` | §2 |
| S `DBA_PUSH_VAPID_KEY` | `PUSH_VAPID_KEY` | §2 |
| S `DBA_GATE_SEALING_KEYS` | `GATE_SEALING_KEYS` | §2 |
| S `DBA_WORKLOAD_KEYS` | `WORKLOAD_KEYS` (the workload issuer, B17) | §2 |
| V `DBA_PROVIDER_FLAGS` | `PROVIDER_FLAGS` (JSON `{flag: true}`; GET /api/v1/providers lists flags) | §2 |
| S `DBA_CLERK_SECRET_KEY`, `DBA_CLERK_PUBLISHABLE_KEY`, `DBA_CLERK_WEBHOOK_SECRET` (all or none) | `CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY`, `CLERK_WEBHOOK_SECRET` | §3 |
| V `DBA_OPERATOR_ACCOUNT` (**required**) | `OPERATOR_ACCOUNT` | §3 |
| V `DBA_EMAIL_PROVIDER`, `DBA_SES_REGION`, `DBA_EMAIL_FROM`; S `DBA_SES_ACCESS_KEY_ID`, `DBA_SES_SECRET_ACCESS_KEY` (all or none) | `EMAIL_PROVIDER`, `SES_REGION`, `EMAIL_FROM`, `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY` | §3a |
| S `DBA_TALLY_KEY` | `TALLY_KEY` (tally's service key for `dba`, `tly_dba_…`; without it paid work answers 503) | §4 |
| V `DBA_LAUNCH_APPROVED` | `LAUNCH_APPROVED` (`true` opens paid sign-up) | §4 |
| V `DBA_DORMANT_CLOSURE` | `DORMANT_CLOSURE` (`on` closes dormant accounts, D8; approved with the 2026-12-30 Terms and Privacy) | §8 |
| V `DBA_DEPLOY_ENABLED` | — (push deploys on) | §5 |
| S `ALERT_WEBHOOK_URL` | `ALERT_WEBHOOK_URL` | §7 |
| V `DBA_PROBLEM_REPORTS` | `PROBLEM_REPORTS` (a variable, not a secret: clearing it turns reports off at the next deploy) | §7a |
| V `DBA_COST_SAFETY_HARD_STOP` | `COST_SAFETY_HARD_STOP` (`true` stops the free endpoints) | §7 |

The push skips empty values and never deletes a Worker secret, so clearing a GitHub variable does
not undo it: set it to another value (`DBA_LAUNCH_APPROVED=false`) or run
`npx wrangler secret delete NAME`. The vendor integrations' settings are in
[vendor-settings.md](vendor-settings.md). One other optional setting has no GitHub mapping and is set by
hand with `npx wrangler secret put NAME`: `COST_SAFETY_BRAKE_CENTS` (the brake's monthly
projection limit, default 2500 = $25, which is what the [loss budget](loss-budget.md) allows). `GIT_SHA` is set by the deploy itself. Settings
that exist only for local work (`STATUS_PUBLISH_DELAY_MS`, and the attestation test roots and
`TPM_EK_TEST_CA`, which are honoured only when `ENVIRONMENT` is `local`) live in
`wrangler.local.toml` or the test environment and are never set in production.

## 1. Cloudflare

1. Add the `devicebasedauth.org` zone to the same Cloudflare account as hashbin and cronly (the
   Workers Paid plan is already paid there). The Worker routes `devicebasedauth.org/*` and
   `www.devicebasedauth.org/*` need DNS records to receive traffic: if none exist, add proxied
   `AAAA` records for `@` and `www` with content `100::`.
2. Create the R2 bucket `dba-status-prod` and connect the custom domain
   `status.devicebasedauth.org` to it (R2 → bucket → Settings → Custom domains; leave the r2.dev
   URL off). Add a cache rule for that hostname that ignores query strings, so cache-busting
   requests cannot multiply R2 reads.
3. Create a deploy API token with *Account · Workers Scripts:Edit*, *Account · Workers R2
   Storage:Edit*, *Account · Account Settings:Read* and *Zone · Workers Routes:Edit* (zone
   devicebasedauth.org) as the GitHub secret `CLOUDFLARE_API_TOKEN`, and a read-only *Account
   Analytics* token as `CLOUDFLARE_ANALYTICS_TOKEN`. Store the account id as the GitHub secret
   `CLOUDFLARE_ACCOUNT_ID`.
4. Nothing to copy for the cost monitor: each deploy looks up the Durable Object namespace IDs of
   every class in `wrangler.toml` (`scripts/do-namespaces.mjs`, with the deploy token) and stores
   them as `COST_SAFETY_DO_NAMESPACES`. If the lookup fails, the deploy warns and uses the GitHub
   variable `DBA_DO_NAMESPACES` (comma-separated IDs, optional). Until the analytics token and
   namespaces are set, the cost monitor fails and the brake stops the free endpoints.

## 2. Keys

```bash
node scripts/generate-issuer-key.mjs dba-YYYY-MM
```

Store the output, wrapped in a JSON array (`[ … ]`), as the GitHub secret `DBA_ISSUER_KEYS`. Store a
random 48+ character string as `DBA_TOKEN_SIGNING_KEY` (`openssl rand -base64 48`; the check
requires 32+). Never reuse the local key from `wrangler.local.toml`; the deploy check refuses
`local-` key ids. Routine rotation: put the new entry **first** (the first entry that is neither
`"retired": true` nor `"withdrawn": true` signs) and keep the old one, which stays in the JWKS,
until every credential it signed has expired (400 days at most). After a compromise follow
[issuer-key-compromise.md](issuer-key-compromise.md) instead.

Security notices (Web Push to the owner's browsers when credentials, API keys or enrollment
tokens are issued, master plan §10) need a VAPID key: store the output of
`node scripts/generate-issuer-key.mjs --vapid` as `DBA_PUSH_VAPID_KEY`. Keep it for good: browsers
subscribe to this exact key, so replacing it silently ends every subscription (owners would have to
turn notices on again). Without it the dashboard does not offer notices.

TOTP gates (task B7) keep each authenticator app's seed sealed with AES-256-GCM. Store
`[{"kid":"gate-YYYY-MM","key":"<output of openssl rand -base64 32>"}]` as `DBA_GATE_SEALING_KEYS`.
To rotate, put a new key **first** (it seals; every listed key still opens) and keep the old one
until no gate uses it. A leaked sealing key together with a copy of the Durable Object storage
exposes every TOTP seed: delete and re-add every TOTP gate after rotating. Without the secret the
dashboard cannot add TOTP gates (other gates work).

The workload issuer (`https://devicebasedauth.org/workload`, task B17 VX2) signs the short-lived
JWTs that users' Google projects, Azure tenants and Anthropic/OpenAI organizations trust for
provider links. It has keys of its own, never the credential issuer's: store the output of
`node scripts/generate-workload-keys.mjs wl-YYYY-MM` (an ES256 and an RS256 key) as
`DBA_WORKLOAD_KEYS`. Without it `/workload/*` and the link routes answer 503
`workload_issuer_unconfigured`. To rotate, put new entries **first** and mark the old ones
`"retired": true` (they stay in the JWKS so vendors that cached it keep verifying); remove them a
day later. Vendors trust whatever this issuer signs for a matching subject, so a leaked workload
key means: rotate at once (put new keys first, **remove** the leaked ones rather than retiring
them) and tell link owners to check their vendor audit logs.

`DBA_PROVIDER_FLAGS` turns vendor features in the registry (VX1) on or off, for example
`{"twilio_links":true}` after its live check. Anthropic and OpenAI links are on since 2026-12-27
(`{"anthropic_wif":false,"openai_wif":false}` turns them off). The D37 family prices were settled on 2026-12-01, so
the routes they price are on; `{"d37_prices":false}` takes all of them off at once (503
`prices_pending`). `{"group_gates":false}` turns group gates
off (on since the `group_invite` price was approved). The current state of every flag is public
at `GET /api/v1/providers`.

## 3. Clerk (optional) and the operator account

Clerk is an optional sign-in provider (`src/providers/sign-in/`). Without it the dashboard signs in
with devices only and accounts are made by paying with a device; `/webhooks/clerk` answers 404 and
linking a Clerk sign-in answers 503 `clerk_unavailable`. To offer it, create a separate Clerk application for devicebasedauth.org (Google and GitHub sign-in, like
hashbin, with email addresses still collected) and its production instance for the domain: add
the DNS records Clerk lists as CNAMEs with the Cloudflare proxy **off**, and give Google and
GitHub production OAuth credentials of your own. Secrets: `DBA_CLERK_SECRET_KEY`,
`DBA_CLERK_PUBLISHABLE_KEY`; add a webhook to `https://devicebasedauth.org/webhooks/clerk` for
`user.created`/`user.updated`/`user.deleted` and store its signing secret as
`DBA_CLERK_WEBHOOK_SECRET`. Set the GitHub variable `DBA_OPERATOR_ACCOUNT` to your own account id, a
devicebasedauth.org account (`acct_…`, from paying to sign up with a device) or, with Clerk, your
Clerk user id (`user_…`): that account owns the first-party audiences (devicebasedauth.org, hashbin.org, cronly.org,
subetha.us) and pays for their online decisions and OpenID Connect sign-ins, so keep it funded.

Use session token version 2 (the default for new Clerk applications): its `fva` claim says how many
minutes ago the user last verified a factor. Creating API keys, approving or issuing `dba:*`
credentials, and raising budget limits need `fva` within 10 minutes (task S8); without the claim
those operations are refused. Check after deploying: sign in, wait 11 minutes, try to create an API
key (expect "Please confirm it is you"), sign in again, and it succeeds.

The `user.created`/`user.updated` webhook also carries the user's primary email address; once
Clerk has verified it, it is where security emails go (next section), unless the owner verified an
address with devicebasedauth.org itself. `user.deleted` never closes an account: it forgets the
link and the address that came from Clerk.

**Linking a password sign-in to an account made without Clerk (task B9).** Customize the session
token (Clerk dashboard → Sessions → Customize session token) with:

```json
{ "dba_account": "{{user.public_metadata.dba_account}}" }
```

The Worker writes `public_metadata.dba_account` through Clerk's Backend API when an owner links a
sign-in, and accepts the claim only when that account names the same Clerk user back. Check after
deploying: create an account by paying (no Clerk), add a password sign-in on its Account page, sign
out, and sign in with that password sign-in: the dashboard opens the same account id.

## 3a. Security email (Amazon SES, optional; task S8, D9)

Takeover-sensitive events (credentials that can act on the account, API keys and connected apps,
enrollment tokens, gates, sign-in gates and recovery codes, raised limits, reinstated devices)
are emailed at once, other issuances in at most one digest an hour; each email costs the account
the `notice` price when it is queued. Without this section nothing is emailed or charged, and the
Web Push notices still work.

1. In Amazon SES (any region; `us-east-1` is fine), verify the domain `devicebasedauth.org` with
   Easy DKIM (add the three CNAME records in Cloudflare DNS), set a custom MAIL FROM domain, and
   publish a DMARC record. Request production access (leave the sandbox), stating that the mail is
   transactional security notices to verified account owners.
2. Create an IAM user allowed only `ses:SendEmail` on that identity. Store its access key as the
   GitHub secrets `DBA_SES_ACCESS_KEY_ID` and `DBA_SES_SECRET_ACCESS_KEY`.
3. Set the GitHub variables `DBA_EMAIL_PROVIDER=ses`, `DBA_SES_REGION` (for example `us-east-1`) and
   `DBA_EMAIL_FROM` (for example `devicebasedauth.org <security@devicebasedauth.org>`). The deploy
   check refuses a partial set.
4. Set an AWS Budgets alert on the AWS account, so [loss-budget.md](loss-budget.md) covers email too.
5. Check after deploying: with a funded account, create an API key and expect an email within a
   minute; the ledger shows a `notice` charge and the audit trail `email.sent`.
6. The pages offer email by themselves then. Take out what `frontend/docs/accounts.html` says about
   none being sent (`#no-email-yet` and the two links to it).

## 4. Money: tally

Balances, deposits, refunds and Stripe live in tally (`../tally`, `https://tally.devicebasedauth.org`),
the ledger shared with hashbin.org, cronly.org and subetha.us. DBA charges each operation against
a lease of the user's DBA allowance (`hold:<account>:dba`) and settles with tally in batches from
the account's alarm (`src/durable-objects/tally.js`). DBA has no Stripe keys or webhook any more;
`wrangler.toml` sets `TALLY_ORIGIN`.

1. **Register DBA with tally** (tally's operator route), with weekly settlement and 30-day leases,
   which the price floors assume (docs/business/pricing.md, "Money in tally"):
   `POST /v1/admin/services {"id": "dba", "name": "devicebasedauth.org", "settings":
   {"settle_max_age_ms": 604800000, "lease_ttl_ms": 2592000000}}`. Store the returned key as the
   GitHub secret `DBA_TALLY_KEY` (shown once). Until it is set, paid work answers 503
   `ledger_unavailable` and free work goes on.
2. **Add DBA's origin** to tally's `RETURN_ORIGINS`, so tally's checkout may return to
   `https://devicebasedauth.org` (paid sign-up returns to `/signup.html#paid`).
3. **Opening balances.** Balances kept here before the move are not spent any more; each account
   shows its last one as `pre_tally_balance_microdollars` (`GET /api/v1/account`). Post it once as
   a tally opening entry for the same account (tally `POST /v1/admin/opening`; tally T5, T16: not
   refundable). Only the owner's account had a balance at the move.
4. **Paid sign-up** (task B9, tally T14): DBA reserves the `acct_` id and asks tally
   (`POST /v1/service/signups`) to open the payment. tally's webhook moves the whole credit into
   the new account's DBA allowance, and completing the sign-up creates the account once DBA sees
   it. In production it answers 503 `launch_pending` until `DBA_LAUNCH_APPROVED=true`; tally has its
   own `LAUNCH_APPROVED`. Check after deploying: on `/signup.html`, pay $5, come back signed in,
   and see the balance and the account id on the Account page.

**Refunding a sign-up that was paid but never completed** (the person closed the page and lost the
browser's key, so nobody holds the account): the payment and the allowance are in tally under the
`acct_` id; refund it there (tally's operator refund) per the terms. DBA stored nothing for it.

## 5. Deploy

Set the GitHub variable `DBA_DEPLOY_ENABLED=true` to deploy on every push to `main` (or run the
workflow by hand from `main`). The workflow lints, tests, checks secrets, deploys
(`wrangler deploy`), pushes secrets and runs `scripts/verify-production.mjs` (health and deployed
commit, public-only JWKS, OpenID configuration, a price quote, a status list, `LocalDev` refused,
the home page). A deploy restarts every account object, so devices meet a DPoP nonce challenge on
their next request (task D15).

## 6. Publish the packages

Both packages are on npm since 2026-12-16 (0.1.0, task L14), under the `devicebasedauth` npm
organization. A published version can never be reused, so CI (`node scripts/npm-release.mjs check`)
fails when a package's files differ from the release npm holds under the same version: bump it, and
the CLI's exact `@devicebasedauth/verify` pin with the verifier's.

Once per package, the owner sets up trusted publishing on npmjs.com (task `^npm-publisher-setup`):
the package's **Settings**, **Trusted Publisher**, GitHub Actions, with organization or user
`curtcox`, repository `device-based-auth`, workflow `publish-npm.yml` and environment `npm`. The pages
are <https://www.npmjs.com/package/@devicebasedauth/verify/access> and
<https://www.npmjs.com/package/@devicebasedauth/cli/access>. No npm token is made or stored.

To release, run **Publish npm packages** on `main` (`gh workflow run publish-npm.yml`). It tests, packs
each version npm lacks, installs those packages in an empty folder and runs the CLI from there, then
publishes the verifier before the CLI, with provenance. For a few minutes the registry may answer with
an empty `0.0.0-stage` placeholder; check the install after that.

For `devicebasedauth-verify`, configure PyPI Trusted Publishing for `curtcox/device-based-auth`,
workflow `publish-python.yml`, environment `pypi`. Bump the version in
`packages/verify-python/pyproject.toml` for each subsequent release, then run **Publish Python
verifier** on `main`. The workflow builds the source archive and wheel, tests the installed wheel
and publishes both. Verify the release by installing that version from PyPI.

## 7. After launch

- Watch the cost report (SafetyDO) against the [loss budget](loss-budget.md), and alerts (`ALERT_WEBHOOK_URL`, posted when the brake turns
  on and for the status-list capacity alert below).
- Recalibrate prices from a month of measured costs (task S3).
- **Status-list capacity.** Every issuance and rotation takes a status index for good (indexes are
  never reused), and there are `STATUS_SHARDS` × 262,144 of them (16 shards: about 4.2 million).
  A daily alert fires at 80% allocated; when every shard is full, issuance answers 503 `capacity`.
  Raise `STATUS_SHARDS` in `wrangler.toml` and deploy: new shards are used at once, full ones are
  skipped, and existing credentials keep their lists. Never lower it (lists of live credentials
  would stop being served).
- **Issuer key compromise:** [issuer-key-compromise.md](issuer-key-compromise.md).

### tally joined view (2026-12-12)

The ledger is now available as an explicit Sites consent alongside the three siblings. Registry
seed v20 marks only `tally:account:read` as a service action and publishes tally’s summary URL.
The joined view mints a five-minute, one-audience token only after consent. tally has no MCP
server, so it remains outside the connector and gateway catalogs. Its discovery marks absent
interfaces as null. Local stacks keep tally links on localhost:8790 unless explicitly overridden.
The production `TALLY` service binding reaches the ledger for metering, discovery and summary
reads: both Workers use routes in the same Cloudflare zone, where global fetch skips the target
Worker. Local fixtures keep their explicitly configured loopback transport.

### Long owner approval windows (2026-12-12)

Approval windows default to 15 minutes and accept a user preference up to 96 hours. For agent
launch work, the owner requests the full 96 hours explicitly: use `enroll --wait 345600` or
`confirm --wait 345600`, and credential lifetimes of at least 96 hours. The CLI sends that server
approval window, so an agent usage-window interruption does not discard the request. Enrollment
also saves its private pending state for `dba --profile NAME enroll --resume`, preserving its
key and approval link; long enrollment receipts remain collectable for the requested window
after the owner decides. Explicit automatic-allow deadlines retain the signed gate policy.
Browser SDK 1.6.1 uses `timeoutMs` for both the server approval window and local enrollment or
confirmation wait, defaulting to 15 minutes and accepting up to 96 hours.
The confirmation's validity and tally's recent-sign-in requirement are separate controls.

DBA's explicit account read refreshes its allowance from tally before opening the storage
transaction, at most once a minute, so a restored migration allowance appears within a minute.

Tally-only joined sharing was approved and accepted live on 2026-12-12 after fresh sign-in.
The ledger summary is active and matches the reconciled shared/held credit; the three sibling
sharing choices remain off. Production tally top-ups remain closed.

## 7a. Problem reports (optional)

"Report a problem" on the pages and `dba report` send an encrypted report to a SubEtha topic of the
operator's ([what a report holds](../../frontend/docs/problem-reports.html)). Without this section
there is no button and nothing is offered.

1. Run `subetha reports init @you/dba-reports`, or in SubEtha's console open **Reports → Take reports
   on a topic**. The private key stays with you: keep a copy, since nobody can read a report without it.
2. Set the GitHub variable `DBA_PROBLEM_REPORTS` to the line it prints: the topic, its public
   key and the days it keeps a report (1 to 90):
   `{"topic":"@you/dba-reports","key":{"kty":"EC","crv":"P-256","x":"…","y":"…"},"days":30}`.
   The deploy check refuses anything else, a private key (`d`) above all: the site publishes this.
3. After the next deploy, `/app.html` shows the button in its footer. Send yourself a report, and open it
   by its number: `subetha reports show @you/dba-reports R-…`, or the console's **Reports** tab.

Never put the topic in `wrangler.toml`: a fork would send its people's reports to you.

## 8. Dormant accounts (D8; off)

`DBA_DORMANT_CLOSURE=on` closes accounts nobody has used for 12 months
(`src/durable-objects/account/dormancy.js`). Leave it unset until legal has approved the Terms and
Privacy wording and what must be retained. While it is unset nothing is recorded or scheduled.

- **What closes:** an account with no DBA allowance, no live credential, API key or
  enrollment token, no gate, link, audience or other record something relies on, and no dashboard
  visit for 12 months (up to 13, because a visit is recorded at most once in 30 days).
- **Notice:** Web Push and a free email (if SES is configured), at least 30 days before. Signing in cancels it.
  An account with no way to be reached closes all the same (O4).
- **Closing** deletes every record except revoked devices and the profile's id and dates, and
  releases an address verified here for use on another account. The Google or GitHub sign-in the
  account began with opens it again, empty.
- **Accounts without that way back** (made by paying with a device, or whose own sign-in was moved to
  another account or deleted) close only when tally says the account holds no money at all
  (`holds_money`, tally DECISIONS T29; no answer keeps it open). Unused recovery codes and linked
  sign-ins are kept and open it again, empty. A moved sign-in goes on opening the account it was
  moved to; unlinked there, it opens this one again. Moving it counts as a visit.
- **What never closes:** the operator's account.
- **When turned on**, an account's 12 months start at its next visit or alarm. An account with
  neither is not looked at.
