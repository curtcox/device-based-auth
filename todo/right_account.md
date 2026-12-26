# Sign in to the account asked for, or to none

Status: **in progress since 2026-12-24; `^ra-cli`, `^ra-server`, `^ra-sdk`, `^ra-pages`,
`^ra-grantors`, `^ra-links`, `^ra-site`, `^ra-remember` and `^ra-several` are built
(2026-12-25).** Written to be picked up cold. Tasks: `^right-account` and its
parts in [TASKS.md](../TASKS.md). It builds on `^multi-device` (one person, one account, several ways in);
this is about the person who has two accounts anyway.

## 1. Why

Owner request 2026-12-24: a login should "either result in a login for a particular specified account or no
login at all". Being signed in as an account that can do nothing there is worse than being refused: every step
looks as if it worked, and a later one fails for a reason that names no cause. "Sign out, then sign in to the
other account" is the advice given today, and it is far easier said than done.

What happened that day, twice in a row: a command asked to enroll a computer, naming no account. The browser
was signed in to the person's other account, and Approve succeeded. The command stored the credential and
printed the account's id among its other output. The site then refused every request.

## 2. What the owner decided (2026-12-24)

1. **When to insist.** When a link, command or site names the account; and, when nothing does, on the account
   this browser or command used before. Using another one then takes a deliberate choice.
2. **An account already signed in stays.** A browser can hold several accounts at once. A request for B uses
   B, and A is neither signed out nor changed.
3. **Hints only where the account has been used.** A browser that has signed in to the account may say how
   ("GitHub, @name"). Any other shows the account id and nothing more.

## 3. The rule

A request has at most one **expected account**: named (the request says so) or, failing that, remembered.
It ends in exactly one of three ways:

- signed in, or approved, as the expected account;
- the person deliberately picks another account, which is possible only when the expected one was remembered;
- nothing: no session kept, no account created, no credential issued or stored, nothing charged.

"Continue with this one anyway" is never offered for a named account. The server is the control and the pages
only say it sooner. Naming an account never shows whether it exists.

**Remembering can entrench a mistake.** After the first wrong approval above, the wrong account is the one
remembered. So: a named account always wins; the page says "this computer used this account before" and always
offers another; and an account a site has refused is not remembered for that site.

## 4. What there is today

| Way in | Today | Gap |
|---|---|---|
| Enrollment that names an account (`requested_account`; `dba enroll --account`, `--site`) | Approving as another is refused, 409 `account_mismatch`; the page offers to switch | Built 2026-12-23, but npm's CLI is 0.2.0, without the options. Optional, so forgetting it changes nothing |
| The same from a web page | `enroll({ account })` or `enroll({ owner_of })`, and an option the SDK does not know is refused | Built 2026-12-24, SDK v1.14.0 |
| Another account on the approval page (`holdTo` in `frontend/js/sign-in.js`) | Opens as the named account when it is signed in here, else shows its sign-in panel. The account that was here stays signed in | Built 2026-12-25 |
| Any sign-in on a page (`renderSignIn` in `frontend/js/sign-in.js`) | On a page held to one account, another one is ended at once; with none named, the account used here before is expected | Built 2026-12-24 |
| The server (`authenticate` in `src/auth/middleware.js`) | Compares `DBA-Account` with the account the caller opens before that account is asked anything | Built 2026-12-24 |
| A site's sign-in (`/authorize.html`, `src/api/oidc.js`) | `claims`, `id_token_hint`: that account or an error; `prompt=select_account` lets the person choose | Built 2026-12-24 |
| A site that accepts only some accounts (`grantable_by`, [spec/grantors.md](../spec/grantors.md)) | The approval page says so in place of Approve; the server refuses, 403 `grantor_not_accepted` | Built 2026-12-24 |
| Links to approve something (`/app.html#approvals&account=…`) | Name the account; the dashboard opens as that one or not at all | Built 2026-12-24 |
| The CLI after an enrollment | Asks for the account it used before, and refuses a credential of another | Built 2026-12-24, in the unreleased CLI 0.3.0 |

## 5. The parts

Each needs tests that end in the third outcome of §3: nothing stored, on the server or in the browser.

### `^ra-server`: refuse before anything is stored (built 2026-12-24)

A request may carry the expected account in a `DBA-Account` header. `requireNamedAccount` in
`src/auth/middleware.js` compares it with the account the caller opens **before** that account's object is
called, and answers 409 `account_mismatch` with `expected_account` and `account`. It covers every way in: a
provider's session, a linked one (`dba_account`), a device credential, an API key, a connected app and local
mode. The header only narrows: it never selects an account the session does not open.

Clerk's webhook opens no account any more; it only updates one that exists. The account opens at the first
request it accepts, and the verified address is read from Clerk's API then (again at most hourly while Clerk
does not answer). Tests: `src/named-account.test.js`.

### `^ra-pages`: the pages hold out for the expected account (built 2026-12-24)

`holdTo(account)` in `frontend/js/sign-in.js`, called after `initAuth()`, makes every request of the page carry
the account and asks the server whether the sign-in is that one. The page is signed in to nothing until it is.

- A sign-in begun on the page that opens another account is ended, and the panel says so. That includes one
  that left the page and came back (`dba-sign-in-started` in this tab's storage, for 15 minutes).
- An account signed in before is left alone: the page shows which one it is, and how to switch.
- Pairing from the panel names the account in the new key's request, so no device of another can add it.

`approve.html` uses it for `requested_account` and the dashboard for its links (`^ra-links`). `authorize.html`
uses it for a site's `sub` (`^ra-site`). `gate.html` signs nobody in, and on `pair.html` the server refuses a wrong pair. Tests: `frontend/tests/right-account.spec.js`. `^md-show-account` is the
display half.

### `^ra-site`: a site can name the account (built 2026-12-24)

`claims` with a `sub` value, or `id_token_hint`: only that account, else an error to the site
(`src/api/oidc-request.js`). `GET /oauth/authorize` reads them once and passes the page a plain `sub`, so no ID
token stays in its address; `oidcAuthorize` checks again before it makes a code, and a device site checks the
device's id there. `login_hint` only suggests. An essential `acr` is enforced like `acr_values`.

`prompt=none` is answered `interaction_required` without looking: people agree to every sign-in, and an answer
that depended on the browser would let any site ask whether a given account is signed in here. `prompt=login`
(`^ra-prompt-login`) asks for the recent sign-in an account's own changes need, and the ID token says when it was in
`dba_confirmed_at`, since the browser could leave `prompt` out; `finish()` checks it.

### `^ra-sdk`: the browser SDK names it too (built 2026-12-24)

`enroll({ account })` sends `requested_account`, and `owner_of: 'example.com'` the account that owns that site.
The credential that comes back is compared before it is saved. Options the SDK does not know are refused
(`packages/browser-sdk/enrollment-request.js`). Pairing honours the name too: a code is not spent on a device of
another account ([spec/pairing.md](../spec/pairing.md) §1). Tests: `enroll-account.test.js` beside the SDK.

### `^ra-grantors`: say it before Approve (built 2026-12-24)

`describe` answers `accepted_accounts` when the sites do not take every account, and readiness the need
`grantor` ([spec/grantors.md](../spec/grantors.md), `src/services/grantors.js`). The page shows it in place of
Approve, with the accounts that can. When exactly one account is accepted, the page treats it as named. Showing
these ids reveals nothing: the site's record is public.

### `^ra-remember`: a browser remembers its accounts (built 2026-12-24)

`frontend/js/accounts-here.js` keeps a list in local storage only: account id, how it signed in ("GitHub,
@name"; as a device), when, and at which sites. Never sent to the server or to a site. An account is added when
it is used (its dashboard opened, a request approved, a site signed in to), not when it signs in; a site's
refusal takes it off for that site.

With no account named, `renderSignIn` expects the likely one: one the site hints at if it was used here, the
last at that site, the last of all. "Use another account" is the deliberate choice, and "Switch account" does not
expect the account just left. A browser already signed in stays so; the consent page says when it used another
account at that site. The Account page shows the list, forgets entries and turns it off.

### `^ra-cli`: a command remembers its account (built 2026-12-24)

`config.json` keeps the account each server last gave this profile a credential from (`accounts`, by
origin), also after `revoke`, `--force` and expiry, and the next `enroll` names it. `--account` and
`--site` override it and `--any-account` lets any approve; an enrollment token or an invitation settles
the account itself. The credential's `acct` is compared before anything is stored (`saveCredential` in
`packages/cli/commands/profile.js`), by `import` too. Tests: `packages/cli/enroll-account.test.js`.

### `^ra-links`: links say which account they are for (built 2026-12-24)

Links to the dashboard for one account's owner (a change's or step-up's `approve_url`, push notices, security
emails) come from `dashboardLink` in `src/utils/dashboard-link.js`: `#<page>&account=<id>`. The
fragment stays out of logs and `Referer`. `frontend/js/link-account.js` reads it and the dashboard holds to it
(`holdTo`); once signed in as that account the name leaves the address bar. A gate link (`/gate.html#…`) is signed
for one request and signs nobody in. A circle's `join_url` is
unchanged: programs read its token as the rest of the fragment, and that token already names the one account the
server lets join. The joined summary's `links` name no account yet: they are DBA's side of the
`dba-site/1` contract the sibling sites share.

### `^ra-clerk-several`: what Clerk allows (researched 2026-12-25; the owner stays on the free plan)

- **Clerk supports it, on a paid plan.** "Simultaneous sessions" is not in the free Hobby plan; Pro includes it, at
  $25 a month, or $20 a month billed yearly ([pricing](https://clerk.com/pricing), read 2026-12-25). Development
  instances have every paid feature.
- **It is off here.** Production's Clerk settings say `single_session_mode: true`
  (`https://clerk.devicebasedauth.org/v1/environment`, public). Which plan the application is on shows only in
  Clerk's dashboard.
- **To turn it on:** Clerk dashboard, the production instance, **Sessions**, **Multi-session handling**, **Save**
  ([guide](https://clerk.com/docs/guides/secure/session-options)). `Clerk.signOut()` then ends every session unless
  given a `sessionId`, so the five calls in `frontend/js/auth.js` must change first.
- **Little depends on it.** Only Google and GitHub sign-ins are Clerk's. A browser can hold one device key for each
  account, and one Clerk session beside them, with nothing from Clerk. Pro adds one case: two accounts
  signed in with Google or GitHub at once, neither of them with this browser as a device.

### `^ra-several-design`: several accounts in one browser (settled 2026-12-25)

**The case to serve first** (the owner, 2026-12-25): a browser that is a device of A opens an approval link for B.
It approves as B, and is still a device of A afterwards. Today the page offers a private window, or leaving A.

**What a browser holds.** Any number of *device sign-ins*, at most one for each account, and at most one *Google or
GitHub sign-in* (several with Clerk Pro). The server needs no change: each request already carries its own
sign-in, and no cookie of ours says who is asking.

- An account's device key lives in the SDK slot `dashboard:<account>`. The slot `dashboard` that browsers have today
  is read as the slot of the account its credential names, and is not moved. The keys differ, so two
  accounts cannot be linked by them.
- The slots themselves are the list of device sign-ins, not `accounts-here.js`, which a person can turn off. The SDK
  gets a way to list its slots, so this needs an SDK release.
- `signup.html` and `recover.html` write to `dashboard` too, over a key that is there. They get a slot of their own
  until the account is known, as pairing has.

**Which account a tab acts as.** One account per tab, kept in `sessionStorage`, shown in the header on every page, and
changed only in that tab. The first that applies:

1. the account the link, command or site names;
2. the one this tab acts as already;
3. of the accounts signed in here, the one last used at that site, else the one last used.

If a named account is signed in here, the page simply opens as it: that is the whole of the first case the second
time. If it is not, the page says so and shows the sign-in panel held to it, with "A stays signed in".

**Adding an account** never touches another:

| Way in to B | While A is a device here | While A is the Google or GitHub sign-in here |
|---|---|---|
| "Use a device you already have" (pairing) | B gets its own slot | B gets its own slot; A's sign-in stays |
| Google or GitHub | B's sign-in stands beside A's device | It replaces A's sign-in. The button says so, and offers to make this browser a device of A first. With Clerk Pro both stay |

- After a request, B stays signed in until its owner signs out or Clerk's session ends (7 days at most). Every page
  shows the accounts signed in here, with a sign-out for just one.
- `pair.html` adds. "Move this browser" stays for a browser that is in the wrong account: it adds, then signs
  out of the old one, with everything `^pair-switch` says and checks before that.
- "Confirm with Google or GitHub" for a device of A needs a fresh Clerk session, so without Pro it ends B's Google or
  GitHub sign-in. The button says so when there is one.

**Signing out.** "Sign out of this account" ends the tab's account only: its device is revoked, or its Google or
GitHub sign-in ended. The list signs out of any one of them, or of all, and asks again first. Another account's device
is never revoked by signing out of one.

**What could go wrong, and what stops it**

| Risk | What stops it |
|---|---|
| A page shows A and acts as B | Once a tab has an account, every request carries it in `DBA-Account`, also when no link named it. The server compares before it opens either (`^ra-server`) |
| Another tab replaces or ends the Google or GitHub sign-in | The next request of this tab is refused, 409 or 401. The tab then shows the sign-in panel for its own account |
| A's device is revoked, and the page goes on as B | `handleUnauthorized` falls back only to another sign-in of the *same* account. Today it falls back to any |
| Someone approves with the wrong one of two accounts | The header and the account card name it. With no account named, the card offers the others signed in here |
| A site learns that one person has both accounts | A site is told of one account and never how many there are; `prompt=none` still answers without looking |
| Whoever picks up the browser reaches more accounts | True, and the same as several sign-ins anywhere. The list is at the top of the dashboard, with sign out of each and of all. Changes that need a confirmation still need it for each account |

**What replaces what.** `switchAccount` and its private-window advice become a list of the accounts signed in here
and "Sign in to another one"; `otherAccountPanel` becomes the sign-in panel for the named account. This goes for the
approval, sign-in (`authorize.html`), dashboard and pairing pages. `frontend/docs/accounts.html` and
[spec/pairing.md](../spec/pairing.md) §4 change with it.

**Not covered:** merging accounts, and the CLI, which has profiles.

**What the owner decided (2026-12-25).** Stay on Clerk's free plan: one Google or GitHub sign-in at a time, beside
any number of devices. Keep the second account signed in until its owner signs out of it. Anyone using the browser
can then use both accounts, so it must be easy to see which are signed in and to sign out of just one. Turning on
Clerk Pro later adds sessions and redoes nothing.

### `^ra-several`: build it (built 2026-12-25)

In `frontend/js/`: `auth.js` holds the sign-ins, `tab-account.js` which one a tab acts as, `signed-in-here.js` the
list. SDK v1.15.0 adds `DBA.slots()`. It was built in this order, each step working on its own: slots and the tab's account in `auth.js` (and the SDK's list); the
approval page, which serves the first case; the sign-in page and dashboard links; pairing, sign-up and
recovery; the header and signing out; docs, `spec/pairing.md` and the security log.

### `^ra-tests`: every way in, with the wrong account (built 2026-12-25)

`frontend/js/right-account.test.js` runs the site's own pages against the real Worker, in memory: a table of tests, each way in (§4) × each start (signed out; signed in to the other account; a device of the
other account; a Google or GitHub sign-in that has no account yet) × named or remembered. Each ends as the
expected account or as nothing, and "nothing" is checked in the server's stores as well as on the page. The CLI,
the SDK and pairing have the same checks beside their code. The steps on real devices are check 10 of
[docs/ops/device-checks.md](../docs/ops/device-checks.md) (`^ra-real`).

## 6. Order

`^ra-release` and `^ra-cli` first: they stop the failure in §1 on their own. Then `^ra-server`, on which the
pages, links and sites depend. `^ra-tests` comes last.
