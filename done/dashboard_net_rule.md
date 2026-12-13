# The dashboard's own sign-in network rule

Status: DN1 (server) built 2026-12-13 (`src/durable-objects/account/dashboard-net.js`,
`requireDashboardUnlocked` in `src/auth/scopes.js`, `src/dashboard-net.test.js`); DN2 built 2026-12-13: the
Gates page section and the page shown outside the rule (`frontend/js/dashboard-net.js`), the
networks guide (`frontend/docs/networks.html#dashboard-net`). No CLI option: sign-in gate settings
are changed only from a signed-in browser session (`session_required` for devices and keys), so a
stolen device cannot loosen them; `dba net test` already shows the address the server sees. Task `^net-followups` (item 1 of
[network_constraints.md](../todo/network_constraints.md) §13a "Left"). Owner 2026-12-13: build this next.

## 1. What and why

An owner can already say "sign-ins to *this site* only from these networks" (`net.default` and
`net.audiences` in the sign-in gate settings, §9 of the network plan). The dashboard itself has no
such rule: a stolen Clerk session cookie, or a copied dashboard device credential, works from
anywhere. This adds one account setting, `net.dashboard`: **the dashboard answers only requests
from these networks**. It narrows *where*; the dashboard gate (B7) already narrows *who*. The two
are independent, and both must pass.

## 2. What it covers

| Caller | Covered | Why |
|--------|---------|-----|
| Clerk session (`Bearer` session token) | yes | the main target: a session token is a bearer cookie |
| Dashboard device credential (aud devicebasedauth.org, `session_key cid:…`) | yes | a device-only account's dashboard; its `dba:*` grant `net` still applies on top |
| LocalDev | yes, in local mode | so the behaviour is testable with `dev:local` (address from `CF-Connecting-IP`, else 127.0.0.1) |
| API keys (`ApiKey dbak_…`) | no | keys are scoped and named; a per-key `net` is a separate follow-up (§8) |
| MCP/connector tokens, joined-view tokens | no | they are not dashboard sessions and never reach `isDashboardSession` |

So "covered" is exactly `isDashboardSession(auth)` (`src/auth/scopes.js`), the same set the
dashboard gate locks.

## 3. The setting

Same shape and cleaning as the per-site rules (`cleanSignInNet`, `src/api/sign-in-gates.js`):

```json
PUT /api/v1/settings/sign-in-gates
{ "net": { "dashboard": { "client": { "addresses": { "cidrs": ["203.0.113.0/24", "2001:db8:1::/48"], "lists": [{ "id": "adl_…", "uri": "…" }] } } } } }
```

- `cidrs` and the account's own `lists` only in the first version. `dns` is refused here
  (`invalid_net`, "DNS names are not supported in the dashboard rule yet"): resolving on every
  dashboard request is a DoH fetch per request; see §8. Latency is refused for the same reason
  site sign-in latency is (a browser session has no DPoP key to time).
- `null` removes the rule. A list the rule names refuses changes and deletion exactly as for site
  rules (409 `address_list_in_sign_in_rule`); `signInListIds` (`account/sign-in.js`) gains
  `net.dashboard`.

## 4. Enforcement

1. `authenticate` already passes each dashboard session through the account object's `init`,
   which returns `dashboard: dashboardState(…)`. `init` also gets the caller's address
   (`networkLocation(request)?.ip`, i.e. `CF-Connecting-IP`).
2. `dashboardState(storage, session, now, addr)` gains a first check: with `net.dashboard` set and
   the address outside it (or unknown), the state is **`net_locked`**, unless the session holds a
   recovery pass (§5). Otherwise today's `open` / `confirmed` / `locked`.
3. `src/index.js`: a `net_locked` dashboard session may call only `NET_LOCKED_ALLOWED` = `whoami`
   and `dashboard-session` (`GET /api/v1/session` and `POST /api/v1/session/recover`). Everything else answers
   **403 `dashboard_net_not_allowed`**: "Your devicebasedauth.org account allows its dashboard
   only from the networks you set; this request came from 198.51.100.7", with `{ address }`.
   Revocation routes are *not* open here (unlike `UNLOCKED_WHILE_GATED`): a session from outside
   the rule is the very case this protects against, and revoking is still possible from inside
   the network or with a recovery code.
4. The check costs no extra storage reads in the common case: the account object keeps the
   compiled rule (CIDRs plus each list's CIDRs, keyed by list version) in memory and rebuilds it
   when `signin_gates` or a named list changes. No price changes; `init`'s counts in
   `src/cost-counts.test.js` gain at most the cold-start reads (one `signin_gates`, one per list).
5. The address is the one Cloudflare sees. The dashboard page shows it ("you are signing in from
   …") so an owner behind a VPN or with IPv6 privacy addresses picks a prefix, not an address.

## 5. Not locking yourself out

- **Recovery codes are required first.** Setting a non-null `net.dashboard` asserts recovery
  codes exist (`recovery_codes_required`, as for a deny-on-timeout dashboard gate).
- **The rule must include you.** A PUT whose new rule excludes the request's own address is
  refused (409 `net_rule_excludes_you`, with `{ address }`) unless the body says
  `"confirm_excludes_me": true`; the dashboard asks first.
- **A recovery code is the escape.** `POST /api/v1/session/recover` from a
  `net_locked` session spends one code (as today) and gives *that session* a recovery pass for
  60 minutes (`dashnet:<session>` = `{ until }`): it may do everything an in-network session may,
  including widening or removing the rule. The pass is per session, never per address. Using it
  writes audit `dashboard.net_recovered` and sends a security email (the account's existing
  security notices, `src/services/email.js`: "a recovery code let a
  sign-in from 198.51.100.7 past your dashboard network rule").
- Losing both the network and the codes leaves account recovery
  (`/api/v1/account/recovery`, email and circles), which does not need a dashboard session.

## 6. Changing the rule

- Narrowing (or adding a rule) takes effect at once, from inside the rule.
- **Widening or removing** waits for the dashboard gate when one is set (`netLoosening` gains the
  dashboard entry and uses `merged.dashboard`'s gates, as site rules use their gates), and always
  needs a recent sign-in (`requireRecentSignIn`). Without a dashboard gate, widening happens at
  once but sends the security email; the session that does it is already inside the rule or
  holds a recovery pass.
- Audit: `settings.dashboard_net_changed` with before/after (CIDRs and list ids only).

## 7. Denials

- Audit `dashboard.net_denied` with the address, at most one row per address per hour (in-memory
  plus a `dashnetdeny:<addr>` row with a 1 h purge), so a flood costs nothing to store.
- The first denial from an address in a day sends the security email (at most 3 a day), since a
  denied dashboard request means someone holds a session outside the owner's networks.
- Dashboard: the Sign-in page lists the last 20 denials.

## 8. Not in this plan

- DNS names in the dashboard rule (needs a per-account DoH answer cache honoring TTLs; reuse
  `src/services/online-dns.js` when wanted).
- A `net` on API keys (a key-level field checked in `authenticate-key`).
- Latency for any browser sign-in (network plan §13a item 1, still needs its own design).

## 9. Build steps

1. **DN1 server.** `cleanSignInNet` accepts `net.dashboard` (no `dns`); `op_put_sign_in_gates`:
   recovery codes required, `net_rule_excludes_you`, loosening via the dashboard gate, list ids;
   `dashboardState` with the address and the recovery pass; `init` takes the address; `index.js`
   `net_locked` handling; `op_dashboard_recover` grants the pass from `net_locked`; audit,
   denial throttle, security emails. Tests in `src/dashboard-net.test.js`: Clerk-like session,
   LocalDev and device credential inside/outside; IPv6 prefix; list rule and list change;
   API key unaffected; self-exclusion refused and confirmed; recovery pass scope and expiry;
   widening waits for the dashboard gate; cost counts.
2. **DN2 clients and docs.** Dashboard Sign-in page section (current address, "this network"
   preset as /24 or /64, lists picker, recent denials, recovery-code prompt when `net_locked`);
   `dba sign-in-gates --dashboard-net` in the CLI; `frontend/docs` sign-in gates guide section;
   OpenAPI summaries; error hints for `dashboard_net_not_allowed` and `net_rule_excludes_you`;
   a Playwright test for the locked page; docs example if transcripts change.
3. Tick the item in network_constraints.md §13a and note it in `^net-followups`.
