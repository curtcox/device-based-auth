# GitHub in composite solutions — plan

task B12; decisions D21 and D23 (prices: D37). It spans DBA, `hashbin.org`, `cronly` and
`subetha`, checked out side by side; each sibling records its part in its own TASKS.md. It
builds on B11 ([joined_accounts.md](joined_accounts.md)): service credentials (J2), job
credentials (J6), the site event fabric (J7) and conventions (J8).

**Shared pieces** are designed in [vendor_integrations.md](vendor_integrations.md) (B17, D36),
which wins where the two differ: GH1 → VX3, GH2 and GH7 → VX7, GH3 → VX5, GH4 → VX4, GH5 → VX12,
GH6 → VX11, GH9 → VX8 and VX9; GH8 and Sigstore are GitHub-only. The owner's live checks are in
[docs/ops/live-checks.md](../docs/ops/live-checks.md).

## 1. Goal

Someone who keeps their code on GitHub should be able to build one solution out of GitHub and the
four sites without pasting long-lived tokens anywhere, with one consent per solution, one place to
see and revoke everything, and spend bounded by DBA grants. Typical solutions:

- A workflow that builds a site, publishes it to hashbin, schedules a nightly check in cronly and
  notifies through subetha, **authenticated by the workflow's own GitHub identity** (no secrets).
- A push, release, issue, pull request or failed workflow run that **triggers** a cronly job or a
  subetha notification.
- A repository path, release asset, Gist or Pages build **published to hashbin**, content-
  addressed and traceable back to the commit and workflow that built it.
- A cronly job or subetha handler that **acts on GitHub**: opens an issue, comments on a pull
  request, sets a commit status or check run, dispatches a workflow, creates a release.
- Organisations that **use GitHub membership** to decide who may approve, use or keep a credential.

## 2. Owner decisions (D21)

| Question | Choice |
|----------|--------|
| Who holds GitHub access | **One operator-owned GitHub App, run by DBA.** Users install it on the repositories and organisations they choose. DBA alone holds the App's private key and mints short-lived, down-scoped installation tokens (or makes the call itself) for hashbin, cronly, subetha, jobs and the user's own devices, under ordinary DBA grants and budgets. No sibling registers its own App or stores a GitHub secret. |
| Identity | **GitHub is a linked identity on the DBA hub.** GitHub sign-in is offered everywhere; the GitHub user is verified and linked once on DBA (by immutable numeric id); siblings learn it through the joined view; grants and gates may name GitHub users, organisations and teams. |
| First phases | All four scenarios: Actions → services without secrets; GitHub events → jobs and alerts; repository/Pages → hashbin; services acting on GitHub. Order in §15. |
| Billing and discovery | **Stripe only** for money (prepaid µ$ balances, unchanged). A free GitHub Marketplace listing for the App and Marketplace-listed Actions, for discovery only. |

## 3. Where it stands

Everything that needs the App is built behind off-by-default flags and has not run against real
GitHub: `github_app` (GH1, the GH2 sign-in, GH4 routes, GH5 import, GH7), `github_directory` (GH7
reconcile) and `github_secret_scanning` (GH8). Turning them on waits on the App registration and
partner enrolment (D23), then the live checks.

| ID | State | Left |
|----|-------|------|
| GH1 | Built: App on the shared `ProviderDO`, `github.com` audience, narrowed `POST /api/v1/github/token` (revoked early with the DBA credential), grant-enforcing `/api/v1/github/proxy/*path`, signed `POST /api/v1/github/webhook`, `test-utils/fakes/github.js` | Register the App (D23); live check |
| GH2 | Built: `POST /api/v1/identities/link` with `provider: github`, linked identity records, joined view, `dba:identity:read`, `sub_github` | Live check |
| GH3 | Built: `github` trust policies, `POST /api/v1/workload/token`, `setup-dba` in `curtcox/dba-actions` | Live run of a real workflow (live-checks §2.4) |
| GH4 | Built: event routes `/api/v1/github/routes` to `webhook`/`subetha`/`cronly`/`hashbin`; cronly GitHub-verified triggers; subetha `/v1/ingest/github/<id>` | Live check |
| GH5 | Built: provenance statements, `POST /api/v1/github/import` (commit file, release asset, Gist), Sigstore build-provenance bundle verification (`POST /api/v1/github/attestations/verify`, `src/services/sigstore.js`, plus GitHub proxy `/repos/:owner/:repo/attestations/sha256:...`, §9.3), approval-page GitHub Pages owner display (§9.4, noting "your own GitHub Pages" when linked), hashbin import sources, sync and publish back, `hashbin-publish` | Live runs (and setting `SIGSTORE_TRUSTED_ROOTS` in production / wiring hashbin UI to call verify) |
| GH6 | Mostly: cronly `github` action, subetha `as_me` GitHub comment endpoints, hashbin Deployments/statuses | Live check (subetha `as_me` `github_issue`, `github_check_run` and `github_dispatch` built 2026-12-14) |
| GH7 | Built: `require.github`, `group` gates, `organization`/`membership` webhooks into `RosterDO` with offboarding, daily reconcile (`PUT /api/v1/github/directory/<installation>`) | Live check |
| GH8 | Built: `POST /api/v1/github/secret-scanning` revokes DBA keys and forwards sibling keys ([spec/leaked-keys.md](../spec/leaked-keys.md)); hashbin, cronly and subetha revoke them | Partner enrolment (D23); checksummed `tk_`/`se_` prefixes if GitHub needs them |
| GH9 | Partly: dev container feature (in `curtcox/dba-actions`, not yet on GHCR), DBA's `.devcontainer`, "Building with GitHub" page with the coding-agent MCP setup, `github` in site discovery, GitHub sections in every llms.txt | Publish the feature to GHCR; template repositories; Marketplace listings (D23). `cronly-job` and `subetha-notify` Actions built 2026-12-14 |

## 4. GitHub capabilities considered

Every GitHub surface was checked for whether it helps compose the four sites. "Phase" points at §15.

| GitHub capability | Use in composite solutions | Phase |
|-------------------|---------------------------|-------|
| **GitHub Apps** (installation tokens, fine-grained permissions, per-repo selection, one webhook) | The single integration point (§5) | GH1 |
| **OAuth user authorization** (user-to-server tokens) | Verify and link the GitHub user; read org/team membership; account-level actions (Gists) | GH2 |
| **Actions OIDC** (`token.actions.githubusercontent.com`) | Workflows get DBA credentials with no stored secret (§7) | GH3 |
| **Marketplace Actions** | `setup-dba`, `hashbin-publish`, `cronly-job`, `subetha-notify` (§7.4) | GH3–GH6 |
| **Webhooks** (App webhook; repo/org webhooks) | GitHub events → site events → subetha topics and cronly triggers (§8) | GH4 |
| **Contents, Git data, Releases, Gists** | Publish to hashbin with provenance (§9) | GH5 |
| **Artifact attestations** (Sigstore build provenance) | hashbin shows and verifies "built by repo X, workflow Y, commit Z" (§9.3) | GH5 |
| **GitHub Pages** | Host composite apps; honest origin display; move to custom domains or `hashbin.page` (§9.4) | GH5 |
| **Issues, pull requests, comments, labels, Discussions, Projects** | Jobs and notifications that write back (§10) | GH6 |
| **Commit statuses, Check runs, Deployments, Environments** | Report cronly checks and hashbin publishes back on commits (§10) | GH6 |
| **`workflow_dispatch`, `repository_dispatch`** | cronly schedules and subetha messages start workflows (§10) | GH6 |
| **Organisations and teams** | Principals in grants, team-approval gates, offboarding revokes (§11) | GH7 |
| **Secret scanning partner program, push protection** | Leaked `dbak_`/`hb_live_`/`crk_`/`se_`/`tk_`/`dbae_` keys revoked automatically (§12) | GH8 |
| **Codespaces, dev containers** | `dba` CLI and the four-site local stack in a dev container (§13) | GH9 |
| **Copilot coding agent and other agents (MCP)** | The four MCP servers used from a repository's agent configuration, with an approved DBA credential (§13) | GH9 |
| **npm/GitHub Packages trusted publishing** | Publishing `@devicebasedauth/*` with provenance (task L14); not a user feature | (L14) |
| **Marketplace (paid plans), Sponsors** | Not used for money (D21) | — |
| **Repository/org secrets and variables** | Replaced by OIDC for the four sites; documented as the fallback for API keys | GH3 docs |
| **Deploy keys, SSH keys, GPG/SSH signing keys** | Not needed: the App covers repository access. A later idea: accept a user's GitHub-registered signing key as an extra DBA gate | — |
| **Security advisories, Dependabot** | Operator process for the published libraries only | — |
| **GitHub Enterprise Server / data residency (GHE.com)** | Out of scope for v1; the design keys everything by `github_host` so a per-host App can be added later | later |

## 5. The DBA GitHub App (GH1)

### 5.1 Registration (ops, D23)

- One App, owned by the operator's GitHub organisation, public (installable by anyone), webhook
  URL `https://devicebasedauth.org/api/v1/github/webhook`, setup and callback URLs on DBA,
  "Request user authorization (OAuth) during installation" on, user-token expiry on.
- **Permissions are requested as a menu, not all at once.** GitHub shows a fixed permission set per
  App, so the App asks for the union of what the phases need (read: metadata, contents, actions,
  checks, deployments, issues, pull requests, members (org); write: contents, issues, pull
  requests, checks, statuses, deployments, actions, Pages; account: Gists, email read), and DBA
  never uses more than the *user's DBA grant* allows (§6). Permissions added later make GitHub ask
  every installation to accept them; group additions to keep that rare.
- Private key: GitHub issues PKCS#1 PEM; convert to PKCS#8 for WebCrypto (RS256) and store as
  Worker secret `GITHUB_APP_PRIVATE_KEY`; GitHub allows two keys at once, so rotation is add →
  deploy → delete (a runbook in `docs/ops/` is still to write). `GITHUB_APP_ID`, `GITHUB_CLIENT_ID`,
  `GITHUB_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET` likewise. None ever reaches a response or log.
- Local mode and CI use `test-utils/fakes/github.js` (§14); no test talks to github.com.

### 5.2 Installations and accounts

- Installing redirects to the dashboard (`/app.html?installation_id=…&setup_action=…&code=…&state=…`,
  the GitHub page, which finishes only an install it started). DBA exchanges
  the code for a user token, confirms through `GET /user/installations` that this GitHub user can
  see the installation, and records it on the user's DBA account. An installation id in a URL alone
  never proves anything.
- The shared `ProviderDO` (one per `github_host` + installation id) holds: the target (user or org, by
  numeric id), the repositories selected (from `installation_repositories` events), suspended or
  not, and the DBA accounts that may use it. An org installation may be shared by several DBA
  accounts; each must be an org member with the App authorised (checked at use, §11).
- `installation.deleted`, `installation.suspend` and `github_app_authorization.revoked` events
  mark grants on that installation unusable at once and notify the owner. Repositories are always
  referenced by **numeric id** (renames, transfers and deleted-then-recreated names cannot redirect
  a grant); names are display only and refreshed from events.

### 5.3 Rate limits and GitHub's terms

Installation tokens share GitHub's per-installation rate limit (5,000 requests/hour, more for large
orgs). DBA reads `X-RateLimit-*`, honours `Retry-After` and secondary limits, uses ETags (conditional
requests that return 304 do not count), caches metadata, and refuses (429 `github_rate_limited`,
with the reset time) rather than retrying in a loop. A `User-Agent` identifying the App is set on
every request. The plan stays within GitHub's terms for Apps acting for users: the user chooses the
repositories, sees every grant, and can revoke on DBA or uninstall on GitHub.

## 6. Grants on GitHub and how access is handed out (GH1)

### 6.1 The `github.com` audience

Add a first-party audience `github.com` to `FIRST_PARTY` (`src/services/first-party.js`, registry
seed v6). It is special: DBA itself enforces it (GitHub does not read DBA credentials). Actions map
to GitHub App permissions:

| DBA action | GitHub permission | Notes |
|------------|-------------------|-------|
| `github:metadata:read` | metadata read | implied by every other action |
| `github:contents:read` / `:write` | contents | files, commits, releases, release assets, `repository_dispatch` (write) |
| `github:issues:read` / `:write` | issues | issues, comments, labels |
| `github:pulls:read` / `:write` | pull requests | |
| `github:checks:write`, `github:statuses:write`, `github:deployments:write` | checks, statuses, deployments | report back on commits |
| `github:actions:read` / `:write` | actions | runs, logs, artifacts; `workflow_dispatch` (write) |
| `github:pages:write` | pages | |
| `github:discussions:write`, `github:projects:write` | discussions, org projects | GraphQL |
| `github:gists:write` | Gists (account) | user token (§6.3) |
| `github:members:read` | org members | membership checks (§11) |

Resources narrow them: `repo:<repository_id>` (the UI shows `owner/name`), `repo:<owner_id>/*`
(every repository the installation grants), and, **enforced only in proxy mode**,
`ref:refs/heads/main`, `path:docs/**`, `workflow:<file>`, `environment:<name>`. Limits (`spend`,
`rate`, `window`) work as for any grant. The spec gains these resource forms and vectors
(spec/credential.md, `spec/vectors/`), and all three verifiers learn them.

### 6.2 Two ways to use a grant

GitHub installation tokens can be narrowed to chosen repositories and a subset of permissions, but
**not** to branches, paths, workflows or methods, and they always live one hour. So:

1. **Token handout** — `POST /api/v1/github/token` (DEVICE or service/job credential, grant on
   `github.com`): DBA checks the grant online, mints an installation token restricted to exactly the
   granted repositories and permissions, and returns it with `expires_at`. Refused (403
   `github_grant_too_narrow_for_token`) when the grant has `ref`/`path`/`workflow`/`environment`
   resources, because the token could exceed them. Suitable for git clients, `gh`, Octokit.
   DBA keeps the token encrypted in `ProviderDO` until it expires, only so that revoking the DBA
   credential can revoke it early (`DELETE /installation/token`); otherwise revocation would leave
   up to an hour.
2. **Proxy** — `ANY /api/v1/github/proxy/<github api path>` (and `POST …/graphql`): DBA evaluates
   the request against the grant (method, repository id, ref, path, workflow, environment; GraphQL
   by an allow-list of operations per action), makes the call with an installation token it never
   hands out, and returns GitHub's response with DBA cost headers. The default for jobs, pages and
   agents, and the only option for fine-grained grants.

Both are billable (D37 `provider_token`, `provider_proxy`): reserve before the call, charge after, `?dry_run=1`. A GitHub error is
passed through as `{ error, code: "github_<status>", github: { status, message, documentation_url } }`.

### 6.3 User tokens

User-to-server tokens (8-hour access, 6-month refresh) are needed to verify identity (§11) and for
account-level actions (Gists; acting "as the user" where GitHub records the user, not the App).
DBA stores the refresh token encrypted (key derived from a Worker secret, bound to the account and
host, as cronly does for job secrets), never returns it, and uses it only for grants that name the
`as: "user"` option. The default is the App identity (`<app>[bot]`), so actions by jobs are visibly
automated in GitHub.

## 7. GitHub Actions → the four sites without secrets (GH3)

### 7.1 Trust policies

A DBA account adds a **GitHub trust policy** (dashboard or API
`POST /api/v1/workload/trust-policies`, kind `github`), like trusted publishing on npm and PyPI:

```json
{
  "name": "site release",
  "github_host": "github.com",
  "repository_id": 712345678,          // shown as owner/name; matched by id
  "repository_owner_id": 1234567,
  "ref": ["refs/heads/main", "refs/tags/v*"],
  "environment": "production",         // optional; recommended for writes
  "workflow_ref": ".github/workflows/release.yml",   // optional; or job_workflow_ref for reusable workflows
  "event_name": ["push", "workflow_dispatch"],         // pull_request_target and fork events denied unless listed
  "runner_environment": "github-hosted",               // optional
  "grants": [ { "aud": "hashbin.org", "actions": ["hashbin:content:write"] },
              { "aud": "cronly.org", "actions": ["cronly:jobs:write"], "resources": ["job:site--*"] },
              { "aud": "subetha.us", "actions": ["subetha:publish"], "resources": ["@me/releases"] },
              { "aud": "github.com", "actions": ["github:checks:write"], "resources": ["repo:712345678"] } ],
  "budget_usd_per_month": 2,
  "token_lifetime_s": 900
}
```

Creating or widening a policy is a sensitive change (recent sign-in or gates, security notice;
S8). When the user has the App installed on that repository, the dashboard offers repositories,
environments and workflows from it; without the App, the user types `owner/name` and DBA resolves
the ids from the public API once.

### 7.2 Exchange

1. The workflow requests an OIDC token with `audience: https://devicebasedauth.org` (needs
   `permissions: id-token: write`).
2. It generates an **ephemeral P-256 key in the runner** and calls `POST /api/v1/workload/token`
   (PUBLIC; RFC 8693 token-exchange shape) with the OIDC token and the public key.
3. DBA verifies the token against GitHub's JWKS (cached, issuer `https://token.actions.githubusercontent.com`
   or an enterprise's customised issuer listed in the policy), checks `aud`, `exp`, `iat` skew,
   a `jti` replay cache, and every policy field **by id**. One policy must match; ambiguous matches
   are refused.
4. DBA issues a **workload credential**: an ordinary DBA credential whose `cnf` is the runner's
   ephemeral key, `device: { kind: "workload", name: "GitHub Actions owner/repo run 123" }`, a
   new claim `wl: { github: { repository_id, run_id, run_attempt, sha, ref, workflow_ref, actor_id } }`,
   lifetime ≤ the policy's (max 1 hour), and the policy's grants. The device key never leaves the
   runner, so the "private keys never reach the server" rule holds; a DPoP-less bearer form
   (one audience, ≤ 5 minutes, `dba-access+jwt`) is available for curl-only steps.
5. Siblings already accept DBA credentials and access tokens, so **no sibling change** is needed to
   accept workflow calls; their audit logs show the `wl.github` fields.

Workload credentials are not listed as devices and create no subetha device rent (same rule as
service tokens, J1/J2). They are charged to the policy owner's DBA balance at the D37
`workload_exchange` price, and the policy's budget is enforced per site through each grant's
`limits.spend_usd_per_month`, like J5 manifests.

### 7.3 Abuse cases the exchange must refuse

Pull requests from forks (`event_name` `pull_request`/`pull_request_target` unless explicitly
allowed, and then read-only grants only); a renamed or transferred repository (ids differ); a
reusable workflow called from an unexpected repository (match `job_workflow_ref` when set); a
replayed OIDC token (`jti`); self-hosted runners when `github-hosted` is required; a deleted policy
or an empty balance (402 before any work). Tests cover each.

### 7.4 Actions

A public repository `devicebasedauth/actions`, for now [curtcox/dba-actions](https://github.com/curtcox/dba-actions) (Marketplace-listed, versioned with immutable tags;
docs tell users to pin by commit SHA):

- `setup-dba` — exchanges the OIDC token, keeps the ephemeral key in the runner's memory/temp dir,
  installs the `dba` CLI, and exports a helper so later steps run `dba fetch <url>` (signed DPoP
  requests) or `dba token <audience>`.
- `hashbin-publish`, `cronly-job` (create/update/trigger), `subetha-notify` — thin wrappers over
  `setup-dba`, each documented with a CI-executed sample against the local stack (§14).
- Each step writes a job summary with what it did and what it cost.

`dba workload token` does the same from the CLI, so GitLab or other OIDC CIs can be added later
with only a new issuer type.

## 8. GitHub events → jobs and notifications (GH4)

### 8.1 App webhook (preferred)

`POST /api/v1/github/webhook` (PUBLIC, raw body):

1. Verify `X-Hub-Signature-256` (HMAC-SHA256, constant-time) before parsing; reject unsigned.
2. Deduplicate on `X-GitHub-Delivery` (24 h in `ProviderDO`). GitHub does not redeliver on its own,
   so DBA answers 2xx fast and does the work from an alarm/queue.
3. Find the installation and its DBA accounts. Only accounts that created a **GitHub event route**
   receive anything; events with no route are dropped after the signature check and the cheapest
   lookup (an operator cost, bounded and counted in `cost-policy.js` like Stripe webhooks; see §16).
4. Turn each routed event into a J7 **site event** signed by DBA: `type: "github.<event>.<action>"`
   (`github.push`, `github.release.published`, `github.pull_request.opened`,
   `github.issues.opened`, `github.issue_comment.created`, `github.workflow_run.completed`,
   `github.check_suite.completed`, `github.deployment_status.created`, `github.star.created`, …),
   `data` = a **trimmed summary** (repository id/name, sender, ref, sha, number, title, conclusion,
   html_url, ≤ 2 KiB) so it fits subetha's 4 KiB and cronly's 8 KiB limits. Consumers that need the
   full payload fetch it through the proxy (§6.2) with their own grant.

**GitHub event routes** (dashboard, API `POST /api/v1/github/routes`): repository (or all of an
installation), event types, filters (branch glob, conclusion, label, author association), and one
or more destinations: a subetha topic (published with the J7 events service credential), a cronly
trigger (a job's trigger, invoked with a DBA-signed request, see §8.3), a hashbin import sync, or a
webhook URL (signed `site-event+jwt`). Each delivery is billable (`provider_event`, D37) from the route owner's DBA
balance; the destination then charges as usual (subetha publish, cronly run).

### 8.2 Direct repository webhooks (no App)

For people who do not install the App, or for events from repositories they do not control:

- **cronly**: a trigger may declare `verify: { github: { secret } }`. cronly then checks
  `X-Hub-Signature-256`, deduplicates on `X-GitHub-Delivery`, accepts bodies up to 1 MiB **for
  verified GitHub triggers only** (still 8 KiB otherwise), and exposes `{{input.github.*}}` fields
  extracted from the payload (the same trimmed summary as §8.1 plus `{{input.github.payload_ref}}`,
  never the whole body in templates). The secret is a job secret.
- **subetha**: an inbound **GitHub transport** (beside its Slack inbound) at
  `/v1/ingest/github/<id>` (the shared ingest, VX4) that verifies the signature, trims the payload
  and publishes to a topic.
- Both document the setup with a screenshot-free checklist and a tested sample.

### 8.3 Triggering cronly from DBA

cronly accepts a trigger invocation authenticated with a DBA credential for `cronly.org` with action
`cronly:run` on `job:<name>` (exists for J6), so DBA calls its existing run endpoint with a short
access token minted from the route's service credential (`purpose: "github-events"`), instead of
holding `tk_` URLs. The run's inputs are the event `data`.

## 9. Repository, releases, Gists and Pages → hashbin (GH5)

### 9.1 Publish from a repository

- **From Actions**: `hashbin-publish` uploads a directory or file built in the workflow, using the
  workload credential (§7). hashbin records provenance from the credential's `wl.github` claim:
  `{ github_host, repository_id, repository, sha, ref, workflow_ref, run_id }`.
- **From hashbin's dashboard or API** ("Import from GitHub"): hashbin calls the DBA proxy with the
  user's grant (`github:contents:read` on that repository) to fetch a tree or release asset **at a
  commit SHA** (never a moving ref without resolving it first), stores each blob content-addressed,
  and records the same provenance without `run_id`.
- **Gists**: import a Gist revision (public Gists through the proxy without a user grant; secret
  Gists need `github:gists:*` with a user token).
- hashbin's supplier scan stops using an operator-wide `GITHUB_TOKEN`: public repositories use
  unauthenticated, cached requests; private ones use the user's grant through the proxy.

### 9.2 Keep it in sync

A GitHub event route (§8) on `github.push` or `github.release.published` can trigger a hashbin
re-import (new hashbin action `hashbin:import:run`), so "this folder of my repository is always
published" needs no workflow at all. Each import is billed to the hashbin balance as usual.

### 9.3 Build provenance

When a workflow attests its output (`actions/attest-build-provenance`), hashbin can verify the
Sigstore bundle for a content hash (public-good Sigstore for public repositories, GitHub's for
private ones, through GitHub's attestations API via the proxy) and show "built by owner/repo,
workflow release.yml, commit abc123" on the content page and in its API. Verification runs once at
publish and is stored; failures are shown, never hidden.

### 9.4 GitHub Pages

- Composite apps hosted on `user.github.io/repo` share one origin per user (`github.io` is on the
  public suffix list, so users are separated from each other, but a user's repositories are not).
  Keep the shared-origin warning, and add what can be proven: the approval page shows
  "github.io — GitHub user alice" and, when the requester's GitHub login equals the approving
  user's linked login, "your own GitHub Pages".
- Recommend custom domains for Pages apps that hold credentials, or `hashbin.page` (hashbin H6).
- A `.well-known/dba-app.json` manifest (J5) can only live at the origin root, so on `github.io` it
  works only from the `user.github.io` repository; the docs say so, and J5's inline manifest is the
  alternative.
- hashbin's H6 "migrate from GitHub Pages" uses §9.1 import.

## 10. The sites acting on GitHub (GH6)

All of these call the DBA proxy with a grant on `github.com`, so every write is checked, metered,
visible on DBA and revocable in one place.

- **cronly**: a typed `github` job action (beside `http` and `javascript`) with operations
  `dispatch_workflow`, `repository_dispatch`, `create_issue`, `comment`, `add_labels`,
  `set_status`, `create_check_run`, `create_release`, `upload_release_asset`, `update_file`,
  `graphql`. It uses the job's delegated DBA credential (J6, the job is the device) and fails with a
  clear "needs approval" state when the grant is missing or revoked. Templates gain
  `{{github.token}}` only for the token-handout case (§6.2), expanded per request, never logged.
  The generic `http` action keeps working with a pasted PAT, documented as the fallback.
- **subetha**: an outbound **GitHub transport** for subscriptions: post a message as an issue or
  discussion comment, open an issue, create a check run annotation, or send `repository_dispatch`.
  Messages are rendered as plain text/escaped Markdown; mentions (`@`) are neutralised unless the
  subscription allows them, so a public topic cannot ping people.
- **hashbin**: after a publish, optionally create a GitHub **Deployment** with environment URL and
  a `deployment_status`, or a commit status, on the source commit (requires
  `github:deployments:write` or `github:statuses:write` on that repository).
- **DBA**: gate requests (B7) can be answered from a pull request comment or check run action for
  repositories with the App (later; listed in §17).

## 11. GitHub identity, organisations and teams (GH2, GH7)

### 11.1 Linking (GH2)

- "Link GitHub" on the DBA account page uses the App's OAuth (PKCE, state bound to the session)
  and stores `{ github_host, user_id, login, linked_at }`; login is refreshed from events and
  shown, id is what matters. One GitHub user links to at most one DBA account; relinking elsewhere
  needs unlinking first and sends security notices to both.
- Clerk "Sign in with GitHub" on DBA (and, optionally, cronly and subetha, whose Clerk apps lack it)
  stays a *sign-in method*; it does not by itself link. "Link GitHub" uses it as the proof until the
  App is registered (`^link-buttons`, 2026-12-27): Clerk's user record holds GitHub's numeric user id
  (`provider_user_id`) with its verification, which an earlier version of this plan said it did not.
- Clerk-free accounts (B9) may add GitHub as a **sign-in and recovery method** (DBA as an OAuth
  client of GitHub), subject to the account's gates like any sign-in method. Off by default.
- The joined view (J3) gains `github: { login, user_id }` for each linked account, and a new
  service-scope action `dba:identity:read` lets a sibling show "GitHub: alice" and match owners
  without asking GitHub itself. A credential may carry `sub_github: { host, id, login }` **only when
  a grant requests it** (`require.subject: ["github"]`) and the user approves, so audiences can
  check it offline; spec, vectors and three verifiers change accordingly.

### 11.2 Organisations and teams (GH7)

- Grant requirement `require.github: { org_id, team_slug?, role? }`: the credential is only usable
  while its owner's linked GitHub user is a member (or holds the role). Checked online at
  `/authorize` and by periodic confirmation (B7 `confirm`), from a membership cache in `RosterDO`
  kept fresh by `organization.member_removed`, `membership.removed` and `team.*` events and a daily
  reconcile (needs the org to install the App with members read). Offline verifiers see the requirement and must deny
  unless a fresh confirmation token is presented, as for `confirm` today.
- **Offboarding**: when a member is removed, DBA revokes (or un-confirms, per policy) every
  credential with that requirement for that user, and notifies the org's chosen subetha topic.
- Gate kind **`group`** with provider `github` (B7; one kind for GitHub teams and Entra and
  Google groups, VX7): "any 1 (or n) members of team X approve". Approvers sign in to
  DBA with their linked GitHub identity and answer on the Approvals page, CLI or MCP as for other
  gates. Audiences' catalog policies may require it.
- Org-level trust policies (§7) may be created by an org admin for the org's repositories and
  billed to that admin's DBA account (teams/shared balances stay out of scope, B11 §15).

## 12. Leaked keys: secret scanning partner programme (GH8)

All four sites issue recognisable keys: `dbak_`, `dbae_`, `dbag_` (DBA), `hbk_`/`hba_`
(hashbin), `crk_`, `tk_` (cronly), `se_` (subetha). DBA's endpoint
`POST /api/v1/github/secret-scanning` (the notice to the siblings is
[spec/leaked-keys.md](../spec/leaked-keys.md)) waits only on enrolment in GitHub's partner
programme (ops, D23). It:

1. verifies GitHub's ECDSA signature (`Github-Public-Key-Identifier`/`-Signature`, keys from
   `api.github.com/meta/public_keys/secret_scanning`, cached);
2. routes each match by prefix to the owning site over a site-to-site credential (`purpose:
   "secret-revocation"`) — each site adds `POST /…/dba/leaked-keys` that revokes the key if it
   exists and is live, and notifies its owner (push/email);
3. answers GitHub with `true_positive`/`false_positive` per token.

Prefixes must be distinctive and fixed-length enough for GitHub's patterns; where they are not
(`tk_`, `se_`), the sites add a checksum suffix to *new* keys (old ones keep working) before
enrolling. Push protection then blocks commits of these keys for everyone. Costs are the operator's
(a security service, bounded by GitHub's volume), recorded in `cost-policy.js` and the pricing doc.

## 13. Developer surfaces on GitHub (GH9)

- **Dev containers / Codespaces**: a dev container feature (`ghcr.io/curtcox/dba-actions/dba`)
  installs the CLI; Codespaces have no OIDC, so the docs show enrolling the codespace as a device
  (approval link, `--key-store file`, short lifetime) and revoking it when the codespace is deleted.
  `scripts/dev-joined.mjs` (J9) gets a `.devcontainer` so the four-site local stack runs in one.
- **Agents**: a documented repository MCP configuration for GitHub's coding agent and other MCP
  clients pointing at the four MCP servers, with the agent enrolling through DBA's agent flow
  (master plan §5.1) and a J5 manifest limiting it to that repository's resources and a budget.
- **Templates**: template repositories (`devicebasedauth/template-static-composite`,
  `…/template-release-pipeline`) that wire §7, §8 and §9 together, each exercised by CI.
- **Docs**: a "Building with GitHub" page on DBA and a section in every site's llms.txt; the
  discovery document (J8 `/.well-known/dba-sites.json`) gains `github: { app_slug, install_url,
  oidc_audience, actions_repo }` (`app_slug` is `GITHUB_APP_SLUG`).
- As built: the feature lives at `curtcox/dba-actions` `features/src/dba` and will publish as
  `ghcr.io/curtcox/dba-actions/dba` (`ghcr.io/devicebasedauth/…` needs a GitHub organisation); the
  coding-agent configuration in `frontend/docs/github.html` uses an agent key in the `copilot`
  environment (agent keys carry actions and a monthly cap, not per-repository resources).
  The templates are `curtcox/dba-template-static-composite` and `curtcox/dba-template-release-pipeline`
  (2026-12-14, public template repositories; CI runs the real Actions against a stub `dba`).

## 14. Testing and local development

- `test-utils/fakes/github.js`: an in-process fake of the API surface used (App JWT check,
  installation tokens with repository/permission narrowing and expiry, the endpoints in §6/§9/§10,
  rate-limit headers, GraphQL allow-list), an OIDC issuer with its own JWKS producing Actions-shaped
  tokens, signed webhook deliveries, and secret-scanning requests. Siblings vendor or import it.
- Unit tests beside the code; route-table access tests for every new route; `src/github.test.js`
  for the end-to-end flows; vectors for the new grant resources, `wl`, `sub_github` and
  `require.github` in JS, Python and Go; price-floor tests and `OPERATIONS` counts for every new
  billable operation.
- CI samples (docs/samples) for: Actions exchange + publish + schedule + notify; event route →
  subetha + cronly; cronly `github` action; hashbin import with provenance. All run against the
  fake; `npm run test:samples` uses it automatically.
- **Live acceptance** (owner): a real App on a test org with a private and a public repository; a
  real workflow; a fork pull request; member removal; a leaked test key in a public repository.

## 15. Order of work and IDs

| ID | Phase | Repos | Depends on |
|----|-------|-------|------------|
| GH1 | App registration, `ProviderDO`, installations, `github.com` audience and grant resources, token handout and proxy, rate limits, fake GitHub (§5, §6, §14) | DBA | D23 (ops) |
| GH2 | GitHub identity linking; joined view `github`; `dba:identity:read`; optional `sub_github` (§11.1) | DBA, then siblings show it | GH1, J3 |
| GH3 | Actions OIDC trust policies, workload credentials, `setup-dba` (§7) | DBA, `curtcox/dba-actions` | — (does not need the App) |
| GH4 | Webhook ingestion, event routes, site events to subetha/cronly; direct-webhook verification in cronly and subetha (§8) | all four | GH1; J7 envelope; §8.2 has no dependency |
| GH5 | hashbin import/publish with provenance, sync routes, attestations, Pages guidance (§9) | hashbin, DBA docs | GH3 (Actions path), GH1 (import path) |
| GH6 | cronly `github` action, subetha GitHub transport, hashbin deployments/statuses (§10) | cronly, subetha, hashbin | GH1, J6 |
| GH7 | Org/team requirements, offboarding, `group` gate, daily membership reconcile (§11.2) | DBA | GH2 |
| GH8 | Secret scanning partner endpoint and per-site leaked-key routes (§12) | all four | D23 enrolment |
| GH9 | Dev container feature, agent configuration, template repositories, docs, discovery, Marketplace listings (§13) | DBA, actions repo | GH3–GH6 |

Progress is recorded in task B12 and in each sibling's own STATUS (hashbin, cronly) or PLAN.md
(subetha), referencing these IDs.

## 16. Cost and pricing (D37)

GitHub's API is free, so prices cover only Workers, DO and R2. The operations are members of the
D37 families ([vendor_integrations.md](vendor_integrations.md) §6): `provider_token`,
`provider_proxy`, `provider_event`, `workload_exchange` and `trust_change`, with counts in
`OPERATIONS` and `src/cost-counts.test.js`. Unrouted webhook deliveries and secret-scanning
requests are operator costs: bounded (signature check before any storage, one DO read) and watched
by the cost monitor; the App can be uninstalled from abusive installations.

## 17. Open decisions and later ideas

- **D23 — App and programme enrolment, Terms and Privacy** (ops/legal): App name and owning org;
  the permission set; Marketplace listing (free) and its developer agreement; secret scanning
  partner enrolment; Terms/Privacy text for storing GitHub ids, logins, membership caches and
  encrypted user refresh tokens on DBA and for siblings receiving GitHub identity through the joined
  view (L11 and each sibling's Terms).
- Later: GitHub Enterprise Server and GHE.com (per-host Apps); answering DBA gates from pull
  request comments or check run buttons; a user's GitHub-registered SSH/GPG signing key as an extra
  gate; GitLab/other OIDC issuers in trust policies; a combined GitHub activity panel on the Sites
  page.
