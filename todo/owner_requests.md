# Owner requests, December 2026

Status: **decided 2026-12-18.** The owner approved every open request except
`^stale-status-reads` (not needed) for building now; G6 GS3 still waits for notjustme.us. The
owner raised these on 2026-12-17. `^account-change-events` was raised and built on 2026-12-19. The last four sections (owner steps
over REST and MCP, finding what DBA can do, approving without a dead end, and both ways to sign in) were raised on
2026-12-19; of these `^first-passkey-docs`, `^both-sign-ins-docs`, `^confirm-status`, `^approve-readiness` and
`^confirm-by-sign-in` are built. "Owner steps that still need the dashboard" was raised on 2026-12-20. Task: `^owner-requests` in [TASKS.md](../TASKS.md).

## `^status-drift-net`: status text drift

The code is ahead of the docs.

- `master_plan.md` §3.6 says `net` rules for sign-in and confirmations are not built, and that the
  browser SDK's latency side is in no release.
- But `src/auth/dba-net.js`, `src/gates-confirmation.test.js` and `src/sign-in-latency.test.js`
  show the `net` rules are built, and `spec/credential.md` §4 says the browser SDK answers timed
  nonces from v1.5.0.
- `spec/circles.md` and `spec/service-circles.md` say local-only, while B19 says deployed.

Bring the text in line with the code.

**Done 2026-12-17.** `master_plan.md` now lists every `net` piece as built and the SDK as v1.8.0
with timed nonces from v1.5.0. The circle specs were right: circle gates and service circles
answer only where `ENVIRONMENT=local` (`circleGatesAvailable`). B19's "deployed" was the drift.
The owner turned them on in production the same day (`^circles-production-fix`).

## `^stale-status-reads`: reads on a stale status list (owner decision)

`spec/credential.md` §5 requires verifiers to fail closed when the status list cannot be fetched.
So a DBA outage longer than the cache (≤5 minutes) locks out every relying party. The options:

1. Keep the rule as it is. Relying parties bring their own break-glass path, or wait.
   **Owner, 2026-12-17:** relying parties wait out DBA outages, or fix DBA by other means, so
   option 2 is not needed.
2. Define an opt-in, bounded, audited mode in which read-only actions continue on the last
   verified list until its signed `exp`.

## `^thirdparty-connectors`: connector tokens for other audiences

Connector records (`spec/credential.md` §6d) cover first-party sites' MCP servers. Other audiences
want agents to reach their own MCP endpoints with the same consent, monthly caps and revocation.

**Done 2026-12-18:** an audience declares `connector: { mcp_url, default_actions }`; MCP clients then
connect to that URL through DBA with the same record, consent (marked as not run by DBA), limits and
Revoke (`src/services/audience-connectors.js`, spec/credential.md §6d, `src/thirdparty-connectors.test.js`).
Prices are unchanged: a consent is an issuance and a refresh a token, paid by the connecting account.

## `^cloudflare-stripe-links`: Cloudflare and Stripe

Without these, a site that manages Cloudflare or Stripe must store a Cloudflare API token and a
Stripe restricted key. Find out
whether either vendor offers workload federation, or short-lived scoped tokens that DBA could mint
per operation the way provider links do. If neither does, record them as unsupported.

**Done 2026-12-18:** [done/cloudflare_stripe_links.md](../done/cloudflare_stripe_links.md). Cloudflare: no inbound federation, but child tokens can be minted; a user-run broker trusting DBA's workload issuer (`^oidc-broker-links`, built 2026-12-18: provider `oidc_broker`, off in production until live check 2.3b in docs/ops/live-checks.md). Stripe: unsupported for now (`^stripe-wif-watch`).

## `^polygon-areas`: polygon areas

Areas such as a highway beltway are polygons, but `where.areas` holds only circles
(`spec/evaluation.md` §3.4). A polygon member with a bounded vertex count would keep evaluation
cheap and offline.

**Done 2026-12-18.** `where.areas` takes `{ polygon: [{ lat, lon }, …] }` with 3–64 corners (256 per
grant), even-odd on a plate carrée map with antimeridian unwrapping; device accuracy must clear
every edge. Polygons need vocabulary 2. Built in the JS, Python and Go verifiers
(`places.js`, `places.py`, `grants_polygon.go`) with shared vectors (`scripts/vectors/place-cases.mjs`)
and cross-checks; small polygons get the dashboard's precise-area warning and coarsen to a circle.

## `^location-reliability`: location reliability tool (owner request)

Per device and over time, the tool would compare:

- network geolocation;
- device-reported location and its accuracy;
- address-list and DNS matches;
- round-trip latency;
- deliberate VPN and relay tests.

It would report, for each area, how often a check passes when it should (pass rate) and passes
when it should not (false-pass rate). Users could then choose which evidence each grant relies on.

**Done 2026-12-18:** `dba location sample` records labelled samples (address, network place, round trip,
optional device reading, tags such as `vpn`); `dba location report --checks FILE` gives each check's
pass and false-pass rates by tag, device and month (`reliabilityReport` in `@devicebasedauth/verify`;
docs: /docs/networks.html#reliability). The browser version for phones is /tools/location.html (^location-reliability-web), done 2026-12-18.

## `^named-area-lists`: named area and time-window lists

These would be signed and published like address lists (`spec/credential.md` §7a). Owners could
then change geofences and hours without reissuing every credential. As with address lists,
widening needs a recent sign-in, and narrowing applies at once.

Done 2026-12-18: `/api/v1/area-lists` and `/api/v1/hours-lists`, named in `where.lists` and
`when.lists` (spec/lists.md §2; docs at /docs/named-lists.html; plan
[done/named_area_lists.md](../done/named_area_lists.md)).

## `^gate-reverify-ui` — show reverification in the Gates workflow

While setting up a staging audience, a signed-in device clicked **Register security key** and received
`reverification_required` before any WebAuthn prompt. The Gates handler currently shows a plain
error, while `frontend/js/dashboard.js` already renders an interactive continuation for that
error. Use the existing continuation and let the owner retry the registration after successful
reverification. Cover both an account that can reverify and one that has no eligible gate.

## `^first-gate-setup` — keep first-factor setup reachable

A device-only account can reach this state after its initial ten-minute sign-in window expires.
`POST /api/v1/gates` needs a recent sign-in, while `POST /api/v1/session/reverify` needs an
existing eligible gate. With only the built-in owner gate, no recovery method or linked sign-in,
and no previously issued setup key, the dashboard gives conflicting directions. API key creation
also needs a recent sign-in.

Paid signup now offers passkey registration with required user verification and recovery-code
creation on the same page during the initial ten-minute window. Recovery points owners to Gates
during their new verification window. An expired session with no eligible gate points to an
already established recovery method or linked sign-in.

DBA ties signup to the new browser key, then reads whether the account's Tally allowance was
funded. Tally's signup checkout saves no customer and the paid event records funding, not a
verified recovery identity. An account with no eligible gate, saved recovery code, verified email
or linked sign-in has no route to restore recent verification. Keep its dashboard session open.
Receipts and a later payment do not establish ownership of the existing account.

The paid signup browser test registers a user-verified passkey and saves codes before recovering
into the same account. The API test verifies that an expired session cannot start or activate
its first passkey, generate recovery codes, or issue a setup key. Existing authorization and
audit paths cover both registration requests.

## `^stage-provisioning` — investigate staged audience automation

The REST API supports reading gates, starting and activating WebAuthn registration, managing
audiences and creating address-purpose webhooks. MCP can read gates and request credential
enrollment. It has no tool for starting owner reverification, provisioning a passkey or creating
an audience or an address gate. WebAuthn creation still belongs to the owner at the authenticator.

Evaluate a documented CLI or MCP-assisted workflow for a single audience. It should prepare and
show the domain proof, desired catalog and webhook changes, hand off to the owner for any
required ceremony or billed write, and resume from the resulting state. Investigate how a
staging operator can use a credential or key scoped to staging, including its read and revoke
operations, without granting account-wide key management or exposing a private JWK or API key.
Cover retries, ownership mismatches and keeping production untouched during staging setup.

**Investigated 2026-12-18:** plan in [staged_provisioning.md](../done/staged_provisioning.md): a resource-limited
staging device credential, `dba audiences plan|apply|status` over a desired-state file, and
resource-scoped audience routes (`^audience-resources`). **Built 2026-12-18** after the owner's
answers (a separate staging account; no SP2; apply pays within the credential's spend limit):
docs at /docs/staging.html. The MCP tools `get_audience`, `plan_audience` and `apply_audience`
followed (`^staging-mcp-tools`; `apply_audience` refuses OAuth sessions).

## `^account-change-events` — tell the owner's own audiences about account changes

DBA tells an account owner about takeover-sensitive changes at once by Web Push and email: a gate
added or removed, sign-in gates changed, recovery codes made or used, a recovery, an API key, app
or agent connection, an enrollment token, a linked sign-in or identity, a workload trust policy,
a raised limit, a reinstated device. An audience the same owner runs (their own control panel,
say `example.com`) hears nothing. Its revocation webhook carries only `credentials.revoked`,
`events.consent` and `webhook.test`. Today it can only poll `GET /api/v1/audit` with an API key
holding `transactions:read`: minutes late, a metered read every few minutes, and a key that
also reads the whole ledger.

Owners who act on these changes in their own tools (raise an alarm, lock their site down, ask
for a passkey) want them pushed, like revocations:

- an opt-in per audience, set by the owner of both the account and the audience (an audience
  owned by another account never gets them);
- a signed event on the audience's existing webhook, for example
  `{ type: "account.changed", account, entries: [{ id, type, at }] }`, naming DBA's audit entry
  types and ids only: no labels, names, addresses or key ids;
- the same takeover-sensitive set the security email sends at once, with the same retries as
  revocation events;
- paid the way security notices are, so delivery is prepaid.

Polling then stops being the only way, and an attacker who takes over an account cannot count on
the owner missing a push.

**Built 2026-12-19** (spec/events.md §5a, `src/durable-objects/account/account-events.js`). Owner
decisions: a separate price at its floor (`account_event`, 27 µ$ per change and audience, retries
included), and security changes only, not the operational notices emailed at once. Also chosen while
building: turning it on needs a recent sign-in; turning it off, or replacing or removing the webhook,
sends one last event to the old address; recoveries a stranger can start are not sent until they are
confirmed or approved, so nobody else can spend the owner's balance.

## Owner steps over REST and MCP

Setting up one audience still sends its owner to the dashboard for several steps. Owners want to do all
of it from a terminal or an agent, and to touch a browser only where an authenticator must. The audience
itself is covered: `dba audiences apply` and the MCP tools `apply_audience` and `setup_audience` need only an
enrolled device credential. What is missing (read in the code, 2026-12-19):

| Step | REST | MCP |
|------|------|-----|
| List, create, revoke an API key | `/api/v1/keys`, dashboard session only; no scope covers it | none |
| Add, remove, test a gate | `gates:write`, but a device credential without `dba:session` cannot pass the recent sign-in check, because `POST /api/v1/session/reverify` is session only | `list_gates` only |
| Turn on `account_events` | `PATCH /api/v1/audiences/:name`, with the same check | not a field of the audience file |
| Change an audience from an MCP client signed in with OAuth | not applicable | allowed for the sites named on the consent page (`^oauth-audience-grants`) |

Two things stay as they are. A passkey is made at the owner's authenticator, so its tool can only prepare
the request, link to it and resume. And no tool result, log or transcript ever carries a key's secret.

### `^owner-approved-changes`: approve one exact change (built 2026-12-20: `src/api/change-requests.js`; kinds `account_events_on`, `gate_add`, `gate_remove`; CLI `dba changes request --wait`)

The recent sign-in check proves a person is present in a dashboard session. A caller without one has no way
to ask, so each step below needs a substitute that is as strong:

- `POST /api/v1/change-requests` takes one exact change (its kind and full parameters) from a device
  credential or API key holding the scope the change needs. It changes nothing.
- The owner sees what would change and who asks, and approves with one of their gates or in a dashboard
  session with a recent sign-in. The requesting device can never approve its own request, and a delayed
  first passkey does not count while it waits.
- The approval is bound to a digest of the change, applies once and expires. `GET` answers pending, applied,
  denied or expired, so a caller can stop and resume.
- Where a route answers `403 reverification_required` to such a caller, the body names this way through.
- Audit entries and security notices are the same as for the dashboard, and name the requester.
- MCP: `request_change` and `get_change_request`. CLI: `--wait`, as `dba enroll` has.

Tests: an altered, replayed or expired approval is refused; a caller without the scope cannot even ask;
pending requests are limited per credential, so a stolen one cannot flood the owner.

### `^api-keys-api`: API keys without the dashboard (built 2026-12-20)

- Scopes `keys:read` (names, scopes and dates) and `keys:write`. Creating is a change request. Revoking only
  narrows access, so it needs no approval. An API key itself never gets `keys:write`.
- A requester can ask only for scopes it holds itself, or the approval page shows the wider ones plainly.
- The secret is sealed to a public key the requester sends and can be collected once. MCP answers with the
  key's id and how to collect it, never the secret.
- `dba keys list|create|revoke`. `create` writes the secret to the OS secret store or a file only the user can
  read, then reads it back and compares. macOS's `security` password prompt keeps only 128 characters of a
  141-character key, and the API answers the result with a plain `401 Invalid API key`.

### `^gates-mcp`: manage gates from MCP and the CLI (built 2026-12-20)

- Tools to add, remove and test a gate, over the existing routes and change requests. Every webhook
  `purpose` is included, so an address-check gate for `https://example.com/address-check` can be registered from
  its public JWK. A private key is never accepted.
- For a passkey or security key, the tool returns a short-lived link to a page that does the registration,
  and a state to poll until it is active.
- Removing a gate says first which grants, audiences and sign-in rules name it.

### `^account-events-apply`: `account_events` in the audience file (built 2026-12-20)

`dba audiences plan|apply` and `plan_audience`/`apply_audience` accept `account_events`. `plan` lists it as a step
for the owner, and `apply` opens the change request and resumes after it. Turning it off needs no approval.

### `^oauth-audience-resources`: let an OAuth grant name audiences (approved, built 2026-12-20 as `^oauth-audience-grants`)

On 2026-12-18 the owner kept `apply_audience` away from OAuth sessions, because their grants name scopes and
not audiences. If consent could name them (`audiences:write` on `staging.example.com` only, with a monthly
spend limit), that reason goes away: the tools would be offered only to a grant that carries resources, and
refused for any other audience. Decide whether to build it, or keep enrolling a device for this.

## Finding what DBA can already do

Someone registering their own production site on 2026-12-19 made an API key, stored it, and debugged a `401`,
although an enrolled device credential with `dba audiences apply` does the job with no key. The feature was
documented, but not at the places they looked. Read on that date:

| Where they looked | What it says | What is missing |
|---|---|---|
| Docs home, MCP section | Lists the tools | None of `get_audience`, `plan_audience`, `apply_audience`, `setup_audience` |
| `frontend/llms.txt` | Accounts, enrollment, gates, revocation | Registering a site: no setup file, `dba audiences` or MCP tools |
| Guide "Staging an audience", `dba help` ("staging") | The whole plan and apply workflow | That it works for a production site too |
| Concept "Audience" | The setup file and the domain proof | Plan and apply, or a link to that guide |
| `packages/cli/README.md` | Other commands | `dba audiences` |
| Dashboard, API keys page | Use a key for servers and scripts | Which of those jobs need no key |
| `POST /api/v1/keys` reference | "The secret is shown once" | That only a dashboard session with a recent sign-in may call it |
| Error entry `invalid_auth` | "Local authentication is disabled"; correct "the field you just filled in" | Anything about an API key |

### `^audience-setup-docs`: one guide to registering a site, found from everywhere (built 2026-12-20)

- A task guide, "Register your site", that starts from what the reader has (a site that publishes a setup file,
  a terminal, an agent, the dashboard) and gives the shortest way for each, production first. Staging becomes
  its section on limiting a credential and using a separate account; keep `/docs/staging.html` working.
- It says what each way needs: which credential and grant, what the owner approves, what it costs, and
  which steps still need the dashboard.
- Link it from every place in the table, add the four tools to the MCP section, and drop "staging" as the
  only label in `dba help`.
- A test keeps it so: every tool in `MCP_TOOLS` appears in the docs home's MCP section, and every guide is
  linked from `llms.txt`.

### `^key-or-device-docs`: say when an API key is not needed (built 2026-12-20)

On the API keys page, in its reference entries and in the docs' authentication section, a short table of
common jobs and the narrowest credential for each: an enrolled device for a person's machine, a CI job or an
agent, and an API key for a server calling `/authorize`. The API keys page says this before the form, with the
`dba enroll` command. The `/api/v1/keys` entries state who may call them and the recent sign-in.

### `^invalid-auth-help`: a `401` that says what to fix (built 2026-12-20)

- The error entry covers each way of signing in. For an API key: truncated or altered in copying, revoked, or
  sent with the wrong scheme (`Authorization: ApiKey dbak_…`).
- The response tells a malformed or incomplete key (wrong prefix, or its signature does not verify) apart from
  one no longer accepted, without telling a stranger whether a key exists.
- The API keys page warns where the secret is shown: macOS's `security` prompt keeps 128 characters and a key
  has 141. Show a command that stores it whole.

## Approving a device without a dead end

On 2026-12-19 the owner opened an approval link for a device asking for `dba:audiences:write`, pressed
**Approve for $0.000111**, and only then read "Please confirm it is you". Pressing that led to a passkey that
starts in 72 hours. The request itself lasts 15 minutes by default. Nothing beforehand said any of this, and
the dashboard then warned that "A passkey is about to get control of this account", with no link. Why:

- `approve.js` calls `POST /enrollments/approve` and handles `reverification_required` afterwards. Yet
  `describe` already returns the grants, and the page already loads the account's gates, for another section.
- Whether a browser is recently confirmed, until when, and what could confirm it can be learned only by being
  refused, or by `POST /session/reverify`, which opens a real request and notifies the owner's gates.
- `/authorize.html` is built the same way. The CLI prints the link with no word of what the owner will need.

### `^confirm-status`: can this browser confirm it is you? (built 2026-12-19, no MCP tool: only a signed-in browser has a session to ask about)

- A free, read-only route (and MCP tool) for the signed-in session: confirmed until when; which active gates
  could confirm it; a waiting first passkey and when it starts; and otherwise the ways in this account has, as
  `noGateHelp` works them out now. It opens no request and notifies nobody.
- The Account page shows it as one line: ready; ready, and which gate will be asked; or not ready, with the
  first step to fix it. **Confirm it is you** works there at any time, not only after a refusal.
- Signup and the Account page say what stays blocked until a gate is active.

### `^approve-readiness`: check first, then ask for a decision (built 2026-12-19)

- On opening, and again when the grants or lifetime are edited, the approval page shows what approving needs:
  signed in, and to which account (the requested one, if named); the sites are registered; enough balance; and,
  for `dba:*` grants and paid app budgets, a recent confirmation. Read-only access for a day stays exempt.
- The server works out the requirement, from the code that enforces it, so the two cannot disagree.
- While something is missing, that step takes the place of **Approve** and leads to its setup, then returns to
  this same request with the edits kept. **Deny** always works.
- If it cannot be finished before the request expires (a 72-hour wait, a 15-minute request), say so first, with
  what to do: when to ask again, and how to make a request that lasts longer (`--wait`, at most 96 hours).
- `/authorize.html` does the same. `dba enroll` says before the link that the owner must be able to confirm.
- The server still refuses as now: the page's check is a courtesy, never the control.
- Browser tests, for each missing item: the page names it before **Approve** can be pressed, and the request can
  be approved after the setup without opening the link again.

### `^first-passkey-docs`: explain the wait and the warning (built 2026-12-19)

`/docs/accounts.html#first-passkey` says why there is a wait, when it ends, what works meanwhile and what cancels
it. `#first-passkey-warning` says what the warning means, how it happened, whether to cancel, and what follows
either way. The offer, the "waiting" text and the warning link to them.

### `^first-passkey-wait-help`: explain the 72 hours (built 2026-12-20)

Beside the offer and the "waiting" text, not only in a guide, say: why there is a wait (whoever is using your
browser could press the same button), what works meanwhile and what does not, the exact time it starts, that
signing out of or revoking the browser that added it cancels it, and that the wait happens once. The page shows
the faster ways in this account has above the offer. The offer says that it also applies to an account whose first
ten minutes passed, and the Gates page shows the time left.

### `^first-passkey-warning-help`: a warning that answers its questions (built 2026-12-20)

"About to get control" sounds like a break-in, also to the person who added the passkey a minute ago.

- The warning says which browser added it and when, and whether that is this browser. If it is, the tone is
  calm: "Your passkey starts on …". If not, it stays an alarm.
- It links to `/docs/accounts.html#first-passkey-warning` (built), which answers:
  - **What does it mean?** From that time the passkey can confirm account changes, approve devices and let a
    new browser in. Until then it can do nothing.
  - **How did it happen?** Someone at a browser signed in to this account pressed **Add a passkey that starts
    in 72 hours**. It is offered only when the account has no other way to confirm its owner.
  - **Should I cancel?** Not if you added it. If you did not, cancel it and revoke the browser that did.
  - **What if I cancel?** The passkey is deleted and nothing else changes. Adding another starts a new 72 hours.
  - **What if I do nothing?** It starts at the time shown, after a reminder a day before.
- The notices sent when it is added and a day before link to the same section.
- A browser test covers both tones, the link and each answer's heading.

## Google or GitHub, and DBA alone

Owner, 2026-12-19: most people will use DBA mostly as a shim for Google or GitHub sign-in, so that must be well
supported; some will want DBA alone; both must be well documented and supported. In `^approve-readiness`,
`^confirm-status` and the first-passkey tasks, every page therefore has to be right for both, and the 72-hour wait
must never be shown to someone who can sign in with Google or GitHub.

### `^both-sign-ins-docs`: document them as equals (built 2026-12-19)

The accounts guide was "Accounts without a password" and described signing in with Google or GitHub only as an
exception. The home page offered card signup only, and the pages said "password sign-in (Google, GitHub or
email)", although the production sign-in offers Google and GitHub and neither a password nor email. The guide now
compares both, and covers creating, confirming, getting back in and switching for each. The home page, signup
page, sign-in panel, Account page, error hints and `llms.txt` name Google and GitHub.

### `^confirm-by-sign-in`: confirm in place (built 2026-12-19)

Once a browser is a device, `reverifyPanel` asks only gates, also when the account has a Google or GitHub
sign-in. With no gate, the person is sent to a private window to sign in, add a gate and come back. Let that
browser confirm by signing in with Google or GitHub right there. The server checks the fresh session token belongs
to this account and its sign-in is recent, then records the confirmation as a gate's answer does. The device stays
signed in. A sign-in to another account is refused, naming neither account's details. The threat is the same as
signing in again in a second window, which is already accepted.

### `^both-sign-ins-tests`: test both kinds (built 2026-12-20)

Local mode replaces the sign-in panel with account names, so no browser test sees the Google or GitHub button, its
words, **Sign in again**, or linking. Stub Clerk's browser script in Playwright, and run signing in, approving,
confirming, linking and recovery once for each kind of account. A test also fails if a page offers a way to sign in
that the production configuration does not have.

### `^sign-in-claims`: what a site learns about the person (approved, built 2026-12-20 as `^sign-in-claims-build`)

Sign in with devicebasedauth.org gives a site only the account id (`sub`, `acct`), with `dev`, `cid` and
`device_name` for a device. A site that moves from Google or GitHub sign-in often needs a verified email address, a
display name or a GitHub login, and cannot get them, so it has to ask for them itself.

- **Recommended:** optional `email`, `profile` and `github` scopes. The consent page shows the exact values, each
  can be refused, and the values say who verified them. Accounts that use DBA alone can give their verified email.
- **Or keep it as it is:** sites never learn more than the id, which protects people better and makes DBA less of a
  replacement for those sign-ins.

## Owner steps that still need the dashboard

Raised 2026-12-20, after change requests, API keys and gates reached REST, MCP and the CLI. An owner setting up
and running a site such as `example.com` still opens the dashboard, or a vendor's page, for the steps below.
The aim is the same as before: do it from a terminal or an agent, and touch a browser only to approve.

| Step | Today | Request |
|------|-------|---------|
| Move a named area, widen hours, change an address list | `PUT` and `DELETE` need a recent sign-in, no change kind covers them, and MCP has no list tools | `^list-change-requests` |
| Let a CI job or cloud workload get credentials | A trust policy needs a recent sign-in; the CLI can only use one | `^trust-policy-requests` |
| Share linked sites' balances with DBA | `POST /api/v1/joined` is dashboard session only | `^joined-share-requests` |
| Require periodic confirmation of a new device | The owner fills in gate, hours and timeout by hand on the approval page | `^enroll-confirm-proposal` |
| Move a site to another account after losing the first | DBA's operator does it by hand | `^audience-reclaim` |
| Use the current CLI, or publish a release | npm's CLI is 0.1.0, without `keys`, `gates add` or `changes`; `npm publish` is approved in a browser | `^npm-trusted-publishing`, `^cli-release` |

### `^list-change-requests`: change a named list by approval

- Change kinds that replace or delete an area, hours or address list. Scope `networks:write`, limited to the lists
  a grant names if it names any.
- The approval shows the difference: entries added and removed, areas in words and on a map link, and which live
  credentials name the list. The digest covers the whole new body and the version it replaces, so a list
  changed in between answers `change_outdated`.
- Removing entries still needs no approval. `403 reverification_required` names the kind to ask for.
- MCP tools to list, read, create and change the lists, and `--wait` on `dba area-lists|hours-lists|address-lists set`
  and `delete`.

**Done 2026-12-21** (`src/api/list-changes.js`): kinds `list_replace` and `list_delete`. The summary spells out the
eight widest entries added and four removed and counts the rest; the dashboard shows the whole new list. A request
holds at most 10 KiB, which its price covers, so a longer list is still replaced from the dashboard. Every address-list change asks, even one
that only removes ranges, as the direct `PUT` does. A grant's `resources` may name list ids, on the direct routes too.

### `^trust-policy-requests`: workload trust policies by approval

- Change kinds `trust_policy_add` and `trust_policy_remove` (scope `workload:write`). The approval names the
  provider, repository or project, branch or environment, sites, grants, lifetime, and whether the bearer form is allowed.
- `dba workload policies list|add|remove`, and MCP tools for the same.

**Done 2026-12-21** (`src/api/trust-changes.js`): the summary names every condition, site and grant in full. GitHub
policies hold numeric ids only, so it links the GitHub API address that shows the repository's name.

### `^joined-share-requests`: share balances by approval

- A change kind for `POST /api/v1/joined` with the exact sites. Turning it off, and alert thresholds, narrow or only
  inform, so they need a scope and no approval.
- An account that is not linked at a site answers with that site's link address, as the read does now.

**Done 2026-12-21** (`src/api/joined-changes.js`): the new scope `joined:write` covers asking, stopping and alerts. The
list of sites replaces the one shared now, and the summary names the sites it stops.

### `^enroll-confirm-proposal`: an enrollment request that proposes its confirmation

A site that accepts only devices re-confirmed every day has to tell its user in prose which boxes to fill
in, and can only refuse the credential afterwards.

- The signed `dba-enroll+jwt` may carry `confirm`: hours between confirmations, time to answer, what a timeout
  does, and optionally gate ids or kinds (`webauthn`).
- The approval page opens that section filled in and says the site asked for it. The owner still chooses the gate
  and may change or remove it, and is told that the site may then refuse the device.
- A gate id that is not the account's is ignored and never confirmed to the requester. Nothing here widens a grant.
- The browser SDK, the CLI and the frame can send it.

**Done 2026-12-21** (`packages/verify/src/confirm-proposal.js`, `frontend/js/approve-confirm.js`): SDK 1.13.0, frame 1.7,
`dba enroll --confirm-every`. The page says when the owner has no gate of the kind asked for. Approving with the box ticked before the
gates loaded is now refused; until now the requirement was dropped without a word.

### `^audience-reclaim`: take over a site by proving its domain

Owner decision 2026-12-20: domain proof and a waiting period, not an operator's manual change.

- A new account proves the exact hostname with the usual domain proof, naming itself, and asks for the audience.
- The old account hears at once by every channel it has, and again before the end. It can refuse from any live
  dashboard session; a refusal ends the request and a new one waits again.
- After the wait (length to settle in the design; the first passkey's 72 hours is the precedent) the proof is
  checked again. Then the audience and its namespace move, with catalog and settings, and the old account's
  webhook, address lists and account events for it stop.
- Decide what happens to credentials the old account issued for the site. The safe default is to revoke them.
- Owner decision 2026-12-21: the wait is 7 days. Credentials the old account issued for the site are revoked when it
  moves (proposed with that question, and not objected to).
- Threats to cover: a hijacked domain, a stale proof file, and repeated requests that wear the owner down.
- REST, `dba audiences reclaim FILE` and MCP. While the old account still works, it can hand the audience over
  directly with a change request.

**Done 2026-12-21** (`src/api/audience-takeover.js`; `spec/domain-proof.md` says what moves and the threats). The command
is `dba audiences takeover DOMAIN`, since it needs no file. Chosen while building: the asking account finishes the
move itself with a new proof, within 7 days after the wait; server keys, listed issuing accounts and redirect URIs on
other hosts go too, as the old owner could still use them; a refusal blocks new requests for 7 days and a withdrawal
until a day after the request was made; the asking account pays for the owner's three emails, which go out whatever the
owner's balance or email settings. No new price: read, audience and notice cover it.

### `^npm-trusted-publishing` and `^cli-release`: releases without a browser

- A workflow like `publish-python.yml`: `workflow_dispatch` on `main`, tests, an `npm` environment, `id-token: write`,
  npm trusted publishing with provenance, and no npm token. It publishes `packages/verify` before `packages/cli`.
- The owner sets up the trusted publisher once per package on npmjs.com.
- Bump the CLI, whose source is still numbered 0.1.0 as published, and release it, so that `npx @devicebasedauth/cli`
  has the commands the docs describe. A check should fail when published sources changed without a new version.

### `^owner-only-steps`: what stays with a person, and why

Document these in one page, linked from the site setup guide and `llms.txt`, so nobody looks for an API:

| Step | Why it stays |
|------|--------------|
| Approving an enrollment or a change request | It is the control. If the asker could approve, a stolen credential could widen itself. |
| Registering a passkey or security key | The browser and authenticator make the key, for this origin. Tools already prepare the request, link to it and resume (`add_gate`). |
| The wait before an account's first passkey | It gives an owner time to notice someone else at their browser. |
| Changing sign-in gates, and making recovery codes | They decide who can get back into the account. A tool result or transcript must never carry a code, and a mistake locks the owner out. |
| Allowing Web Push on a phone or laptop | The browser asks the person, on that device. |
| Adding money | A card payment needs the cardholder. A tool can return the payment link. |
| Accepting npm's, a vendor's or a store's terms | The account holder accepts them. |

For each, give the exact page and the command or tool that comes before and after it.

**Done 2026-12-21:** `frontend/docs/owner-steps.html`, linked from the docs home, the site setup guide, the site map and `llms.txt`.

## Owner steps that still need the dashboard, part 2

Raised 2026-12-21, after the first batch landed. An owner whose site relies on linked sites, for example
`example.com` probed by a scheduler and alerting through a messaging topic, still opens the dashboard or
moves a file by hand for these steps. The aim is unchanged: do it from a terminal or an agent, and touch a
browser only to approve, or not at all where a gate on another device can approve.

| Step | Today | Request |
|------|-------|---------|
| Let linked sites publish their events to a topic | `GET`, `POST` and `DELETE /api/v1/joined/events` are dashboard session only, with no change kind, CLI command or MCP tool | `^site-events-requests` |
| Enroll a headless machine, such as a server with a TPM | `dba enroll` waits on an approval link, which is session only; enrollment tokens are made only in the dashboard or with `curl` and an API key | `^enrollment-token-requests` |
| Bring location samples from a phone to the CLI | The phone page keeps samples in its own storage; the owner downloads a file and moves it to the computer that runs `dba location report` | `^location-sample-handoff` |

### `^site-events-requests`: site events by approval (built 2026-12-21: change kind `joined_events_enable`; `dba site-events`; MCP `site_events`, `share_site_events`, `stop_site_events`)

- A change kind for `POST /api/v1/joined/events` with the exact topic, sources and budget. The approval names
  each source site and the topic, and the digest covers all three, so a different topic needs a new approval.
- Reading the consent and turning it off narrow or only inform, so they need a scope (`joined:write` or a new
  `joined:events`) and no approval.
- `dba site-events show|share|stop` with `--wait`, and MCP tools, beside `dba balances`.
- `403 reverification_required` from the direct route names the kind to ask for.

### `^enrollment-token-requests`: enrollment tokens by approval (built 2026-12-21: change kind `enrollment_token_create`; `dba enrollment-tokens`; MCP `list_enrollment_tokens`, `create_enrollment_token`, `revoke_enrollment_token`)

- A change kind that makes an enrollment token: its audiences, grants, `max_uses` and expiry. The approval shows
  the grants as an enrollment approval does, and the price.
- The token reaches only the asking device, the way `dba keys create` keeps a key's secret: kept in the
  keychain, never printed, and piped on with a `secret` command. `dba enrollment-tokens create|list|revoke`
  and MCP tools.
- Together with a gate on another enrolled device (`dba approvals allow`), a headless machine then enrolls with
  `dba enroll --token` and nobody opens a browser. A token's grant that asks for hardware attestation still
  checks it at redemption.

### `^location-sample-handoff`: phone samples to the CLI, sealed (built 2026-12-21: `dba location receive`; `POST /api/v1/location-handoffs`, `location_handoff`; the phone page's Send to the CLI)

The location reliability tool needs samples from a phone, which has no CLI. Today they move as a downloaded file.

- `dba location receive` prints a one-time link, and a QR code of it, whose fragment holds a fresh public key.
  The phone page, opened from it, seals the samples it holds to that key and posts them. The CLI fetches,
  unseals and appends them to its samples file, then shows the count from each device.
- Opt-in each time, and end to end: DBA stores only ciphertext under a random id, deletes it when it is fetched
  or after 24 hours, and never learns the places. The link's id and size limit bound abuse; posting needs no
  sign-in, fetching needs the CLI's key.
- Or keep it as it is: the file never leaves the person's hands, at the cost of a manual step.

## Owner steps that still need the dashboard, part 3

Owner request 2026-12-23: giving a site its key for online decisions should be done by API, not by
filling out forms. `dba keys create` (change kind `key_create`) already makes the key with one approval.
These gaps remain around it.

### `^key-to-command`: hand a new secret straight to a command

Today it takes three steps: create, `dba keys secret KEY | gh secret set …`, then delete the computer's copy
by hand, with the key's id copied between them.

- `dba keys create … -- COMMAND ARGS` (and `enrollment-tokens create`) runs the command once the owner
  approves, with the secret on its standard input and nowhere else: not in arguments, the environment,
  output or the secret store. `collect CHANGE -- COMMAND` does the same later.
- When the command fails, revoke the key and say so, since nothing holds the secret. Check that the command
  exists before asking the owner.
- `dba keys forget KEY` removes this computer's copy without revoking the key.
- Tests: works, command missing, command fails, denied, collected later; the secret never in output.

### `^key-one-site`: a key for one site

A key with `authorize` or `events:issue` works for every site its account owns. A site's server should hold
one that is good for that site only.

- Optional `audiences` on `POST /api/v1/keys` and `key_create`, checked on `/authorize`, service circles and
  event routes, shown on the approval and the keys page. Keys without it work as they do now.
- A device's grant for `dba:authorize` with a site as its resource must be limited the same way; test it.

### `^request-account`: say which account must approve

A command's request is issued by whichever account approves it, so someone with two accounts can set up a
site from the wrong one and learn it only when a later step is refused. The server already refuses a
mismatch when a linked site names the account (`requested_account`).

- `dba enroll --account acct_…`, or `--site DOMAIN` for the account that owns it. The approval page names the
  account needed, says when the browser is in another one, and keeps the request while the person switches.

### `^site-delegate`: run a site from another of the owner's accounts

Decisions, events and changes for a site need its owning account. An owner who now works from another
account must sign in to the old one for each. `dba audiences takeover --allow` hands over an ordinary site.

- Check whether it covers sites built in to DBA (`first_party`), whose owner is set by configuration, and
  what else follows the owner: keys, event sharing, billing and linked balances. Say what must be made again.
- The design is [site_delegate.md](../done/site_delegate.md): it does not, and naming a second account is smaller. Built that way on 2026-12-24.
- Design first, then build whichever is smaller: a full handover, or naming a second account that may act
  for the site. Either needs both accounts' approval, a wait, and a notice to both.
