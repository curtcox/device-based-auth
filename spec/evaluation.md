# Grant evaluation, vocabulary versions 1 and 2

Implemented by `evaluateGrants` in `packages/verify/src/grant-evaluation.js` (ported as `evaluate_grants` in
`packages/verify-python` and `EvaluateGrants` in `packages/verify-go`). Every implementation MUST
pass [`vectors/evaluation.json`](vectors/evaluation.json): for each case, evaluating `grants`
in `context` yields `expected.allow`, `expected.grant_index`, and per-grant `expected.reasons`.

## 1. Inputs

- `grants` — the credential's grant list.
- `action` — the action being attempted, e.g. `hashbin:content:write`.
- `resource` — optional, audience-defined string.
- `now` — the **verifier's** clock, in seconds. Device clocks are never trusted for time windows.
- `location.network` — what the verifier observed: `{ country, region, lat, lon, ip }`
  (on Cloudflare: `request.cf.country`, `` `${cf.country}-${cf.regionCode}` ``, `cf.latitude`,
  `cf.longitude`, `CF-Connecting-IP`).
- `location.device` — the `loc` claim from the verified DPoP proof: `{ lat, lon, acc_m, t }`.
- `online` — true only when devicebasedauth.org itself is evaluating (it can enforce counters).
- `attestation` — the presented credential's `device.attestation`, if any (credential.md §3a).
- `confirmation` — `{ iat, exp, by_timeout, orgs? }` of the confirmation presented with the credential
  and verified by the verifier (credential.md §9); online, devicebasedauth.org's own record.
- `policy` — the audience's action catalog entry for `action`, if any (§3.8).
- `gate_kinds` — `{ <gate id>: <kind> }` for the issuing account's gates. Only
  devicebasedauth.org knows them, so only online evaluations have it.
- `gates` — `{ <gate id>: { kind, approvals?, people?, min_wait_s?, owner_votes? } }`, the same gates
  with what a policy may ask of them (§3.8). A gate listed here is described by it alone; one that is
  not has the kind in `gate_kinds` and none of the numbers.
- `memberships` — `[{ provider, org, group?, role?, member }]`: the issuing account's organisation
  memberships through its linked identities (§3.6a). Online only.
- `location.network.rtt_ms`, `address_lists`, `dns`, `address_webhook`, `route`, `route_error` —
  what the verifier resolved for the `net` constraint before evaluating (§3.10).
- `area_lists` — `{ <list id>: { areas, ver } }` and `hours_lists` — `{ <list id>: { tz, windows,
  ver } }`: the named lists the grants name in `where.lists` and `when.lists`, as the verifier
  fetched and checked them (credential.md §7b). A list with no entry, or whose entry is not an
  object with a valid body (an area list's `areas` as below, at most 256 with at most 2,048
  polygon corners; an hours list's valid `tz` and 1–64 valid `windows`), is unavailable.

## 2. Decision

The request is allowed when **at least one grant passes**. A grant passes when every check below
passes. Otherwise it is denied. Nothing is allowed by default.

Each failing check adds a reason code to that grant's reason list (all applicable reasons,
in the order of this document). A `grants` value that is not a list denies with the single reason
list `[["invalid_grants"]]`.

## 3. Grant members

A grant may contain only `actions`, `resources`, `when`, `where`, `net`, `limits`, `require`
(`net` only in vocabulary 2, spec/credential.md). An unknown member of the grant, of `when`,
`where`, `limits` or `require`, or of `net` at any depth, makes the grant fail with
`unknown_constraint:<path>` (e.g. `unknown_constraint:require.after_dark`) and no other reasons.
A grant that is otherwise invalid — a value out of range, a wrong type, or an unknown member of a
window, an area, `uses` or a gate entry — fails with `invalid_grant`. The bounds are given with
each member below.

### 3.1 `actions` (required) → `action_not_granted`

1–64 patterns. A pattern is `namespace(:segment)*:last`, where `last` may be `*`. An exact pattern
matches only itself. `ns:a:*` matches any action starting with `ns:a:`. Namespaces are 1–32 of
`[a-z0-9-]`, segments 1–64 of `[a-z0-9_.-]`.

### 3.2 `resources` (default `["*"]`) → `resource_not_granted`

1–64 strings of 1–256 characters. `*` matches anything, including no resource. `prefix*` matches resources starting with `prefix`.
Anything else is an exact match. An absent resource matches only `*`.

### 3.3 `when`

- `not_before` → `before_not_before` when `now < not_before`.
- `not_after` → `after_not_after` when `now ≥ not_after`.
- `windows` (1–16) with `tz` (IANA zone, required with `windows`), and `lists` (1–8 named hours
  lists `{ id, uri }`, `id` = `hrl_` + 8–64 letters and digits, `uri` as for address lists
  (§3.10), no id twice; vocabulary 2) → `outside_time_window` unless `now` is inside at least one
  window: one of `windows` in `tz`, or one of an available hours list's `windows` in that list's
  `tz`. After `outside_time_window` comes `hours_list_unavailable:<id>` for each listed hours list
  that is unavailable, in grant order. A window is
  `{ days?, from, to }` (`days` a non-empty subset of `sun…sat`, default all; `from` and `to` are
  `HH:MM`, `from` up to `23:59`, `to` up to `24:00`, and they differ).
  If `from < to`: inside when today ∈ days and `from ≤ time < to`.
  If `from > to` (overnight): inside when (today ∈ days and `time ≥ from`) or
  (yesterday ∈ days and `time < to`) — an overnight window belongs to the day it starts.

`not_before` and `not_after` are integer NumericDates, `not_before < not_after`.

### 3.4 `where`

`source` (required) is `network`, `device` or `both`, and at least one of `countries`, `regions`,
`areas`, `lists`, `networks` is present (each a list of 1–64, `lists` 1–8): `countries` are ISO
3166-1 alpha-2 codes (`US`), `regions` ISO 3166-2 codes (`US-MO`), `areas` are circles or polygons
(below), `lists` named area lists `{ id, uri }` (`id` = `arl_` + 8–64 letters and digits, `uri` as
for address lists, §3.10, no id twice; vocabulary 2) whose areas join `areas`, `networks` CIDR
ranges. For `both`, the checks run independently against each
source and both must pass.

An area is a **circle** `{ lat, lon, radius_m }` with `lat` −90–90, `lon` −180–180 and `radius_m`
10–20 037 508, or a **polygon** `{ polygon: [{ lat, lon }, …] }` (vocabulary 2, credential.md
`ver`) with 3–64 corners, each `{ lat, lon }` in the same ranges and with no other members. A
grant's polygons have at most 256 corners in all. Corners are joined in order, and the last back to
the first, by straight lines on a plate carrée map (latitude and longitude as plane
coordinates), which keeps evaluation cheap, offline and identical everywhere; for zones up to a few
hundred kilometres the difference from great-circle edges is small. To cross the antimeridian, every
longitude (corners and the location) is first moved by whole turns into
[`ref` − 180, `ref` + 180), where `ref` is the first corner's longitude:
`lon − 360 · floor((lon − ref + 180) / 360)`. After that move a polygon must span less than 180° of
longitude, so a polygon cannot hold a pole. A location `(x, y)` (moved longitude, latitude) is
inside by the even-odd rule: it toggles once for each edge `a→b` with `(a.lat > y) ≠ (b.lat > y)`
and `x < a.lon + (y − a.lat) · (b.lon − a.lon) / (b.lat − a.lat)`. That formula decides locations on
an edge too; keep edges away from the places they decide.

For each source:

- Location absent → `location_unavailable:<source>`.
- Device location without a numeric `t`, or with `|now − t| > 300` → `location_stale:device`.
- **Places** (`countries`, `regions`, `areas`, and the areas of available `lists`) form a union:
  the location must match at least one entry, otherwise `outside_location:<source>`, followed by
  `area_list_unavailable:<id>` for each listed area list that is unavailable, in grant order.
  - Network: `countries` match `country`; `regions` (ISO 3166-2, `US-MO`) match `region`; a
    circle matches when the great-circle distance from `(lat, lon)` to the centre is ≤ `radius_m`,
    a polygon when the location is inside.
  - Device: only `areas` and `lists` are allowed. A circle matches when `distance + acc_m ≤ radius_m`; a
    polygon when the location is inside and at least `acc_m` metres from every edge, measured on a
    flat map centred on the location (east–west degrees × cos(location latitude), both × π/180 ×
    6 371 008.8 m). Accuracy is held against the device; a missing or negative `acc_m` never
    matches.
- `networks` (network source only): the observed IP must be inside one CIDR range, otherwise
  `network_not_allowed`. Networks are checked in addition to places.

Location is evidence, not proof: network location can be moved with a VPN; device location is as
honest as the device. See the master plan §3.5.

### 3.5 `limits`

- `uses: { count, per }` (`count` an integer 1–1 000 000 000; `per` ∈ `minute`, `hour`, `day`, `month` (30 days), `total`) — enforced
  only online by devicebasedauth.org with a counter per credential and grant. Fixed windows aligned
  to the Unix epoch. An access token's uses count on the credential grant it was cut from (its own
  grant indexes differ), and a delegated grant that copied its parent's limit spends the parent
  grant's counter, so neither a token nor any number of delegates adds uses.
- `spend_usd_per_month` (a number 0–1 000 000) — not checked by the evaluator. It is returned as a **caveat** for the
  audience to enforce on its own spending (e.g. hashbin's monthly spend limit; devicebasedauth.org
  counts the model broker's fees against it, `credential_budget_reached`).
- `max_output_tokens` (integer 1–64 000) — model-call output cap caveat. DBA checks Claude `max_tokens`, OpenAI `max_output_tokens` and Gemini `generationConfig.maxOutputTokens` before charging (`403 output_limit_exceeded`). Reads/session ops carry no output count.
- `payers` (1–3 distinct values from `linked`, `link`, `balance`, in preference order) — allowed model payers caveat. DBA never falls back to `balance` unless listed; when no matching grant allows an available payer, the call fails free (`403 payer_not_granted`).
- `links` (1–16 distinct link ids `lnk_` + 16 uppercase hex/alphanumerics `[0-9A-Z]`) — pinned provider links caveat. Model calls, follow-ups and sessions must use a listed link (`403 link_not_granted`); when only one matching link serves the family, the caller may omit `link`.
- `tools` (1–64 distinct entries: `"function"`, `"function:<name>"` (`[A-Za-z0-9_.-]{1,128}`), or server tools `web_search`, `web_fetch`, `code_execution`, `file_search`, `image_generation`) — allowed model tools caveat. Device grants deny all tools when absent (`403 tools_not_granted`); remote MCP, containers and unknown tool types always fail closed (`400 tools_not_allowed`).

Model caveats (`max_output_tokens`, `payers`, `links`, `tools`, `spend_usd_per_month`) apply together on one complete matching grant; older verifiers fail closed on unknown limits.

### 3.6 `require`

- `subject: ["github", "microsoft", "google", "anthropic", "openai"]` — 1–5 distinct providers
  whose linked identity the credential carries as `sub_<provider>` (credential.md §3b). Anything
  else is `invalid_grant`. It constrains nothing at evaluation: the claims are checked when the
  credential is verified.
- `online: true` — the grant may only be used through online authorization.
- `step_up: true` — online, and the account owner must approve each use (never from the device that asked).
- `attestation: "hardware" | "strongbox"` — the credential's `device.attestation` (credential.md
  §3a) must show the key in a TEE, StrongBox, Secure Enclave or TPM (`hardware`), or in StrongBox
  only (`strongbox`); otherwise `attestation_required`. The evaluator reads it from
  `context.attestation`, which verifiers set to the presented credential's `device.attestation`
  (never from the request). An `apple-appattest` attestation is Apple vouching for the **app**
  that reported the key, not for the key, and any developer can ship an app that reports a key it
  can export; so it satisfies `attestation` only when its `environment` is `production` and
  `app_ids` (below) lists its `app_id`.
- `app_ids: ["TEAMID.bundle.id", "android:<package>:<sha256>", …]` — 1–16 app ids, at most 200
  characters each: Apple app ids (10-character team id, a dot, a bundle id of dot-separated
  letters, digits and hyphens) or Android apps (`android:`, a package name of two or more
  dot-separated parts each starting with a letter and then letters, digits or `_`, `:`, and the
  SHA-256 of the app's signing certificate as 64 lowercase hex digits). `context.attestation` must
  be an object whose `app_id` is in the list; otherwise `attested_app_required`. An `android:` id
  matches only an `android-key` attestation, and only one that also reports
  `verified_boot: "verified"` and `device_locked: true` (Android's OS names the app, so a device
  whose OS is not verified could name any app); any other id matches only a non-Android
  attestation.
- `verified_boot: true` — `context.attestation` must report `verified_boot: "verified"` and
  `device_locked: true`; otherwise `verified_boot_required`. `false` requires nothing.

`attestation`, `app_ids` and `verified_boot` are checked offline: the attestation is part of the
signed credential.

- `gates: [entry, …]` — online, and each use waits until every entry is satisfied (1–3 entries).
  An entry is `{ any, timeout_s?, on_timeout?, min_wait_s? }`:
  - `any`: 1–5 different gates of the issuing account, each `"owner"` (any browser signed in to
    the account, or a dashboard device: today's step-up) or a gate id `gate_` + 8–64 letters and
    digits. One allow from any of them satisfies the entry.
  - `timeout_s`: integer 10–604 800, default 300. Over 86 400 (a day) only when every gate in
    `any` is a webhook gate: the issuer refuses others (`gate_timeout_too_long`), and such a
    credential carries `ver` 2 (credential.md). A service can be expected to answer days later; a
    person waiting on a device cannot.
  - `min_wait_s`: optional integer 0–`timeout_s`, default 0. The gate engine records a
    server-time not-before instant when the request opens. An early approval cannot allow
    execution before it. A denial remains immediate, including a veto after early approval
    during the wait (a circle may count refusals as votes instead, circles.md). Reaching this instant without approval is not a pass; `on_timeout`
    still decides an unanswered entry at its deadline. Shortening this wait weakens policy.
  - `on_timeout`: `"deny"` (default) or `"allow"`. With `"allow"` the use goes ahead if nobody
    answers within `timeout_s`, whether the approver ignored the request or could not be reached:
    a veto window, not a check.

  Any other entry member, or a value out of range, makes the grant `invalid_grant`. Gates are
  decided by devicebasedauth.org's gate engine, not by the evaluator: the evaluator only makes the
  grant online-only, and `/authorize` answers `gate_pending` until the gates settle
  (credential.md §8). The device that asks can never approve its own request.
- `step_up: true` is exactly `gates: [{ "any": ["owner"], "timeout_s": 600, "on_timeout": "deny" }]`.
  A grant may not have both (`invalid_grant`).
- `gates_reuse_s` — integer 0–3600 (default 0), only with `gates` or `step_up`: one approval covers
  repeated uses of the same credential, action, resource and audience for this long. 0 means
  each approval is spent by one use.
- `confirmation: true` — the credential carries `confirm` (credential.md §9) and this grant counts
  only while the device holds a current confirmation. Checked offline and online, in this order:
  - no `context.confirmation` object with integer `iat` and `exp`, or `now + 60 < iat` →
    `confirmation_required`;
  - `now − 60 ≥ exp` → `confirmation_expired`;
  - `by_timeout` is anything but `false` and the action's policy has `fail_open: false` (§3.8) →
    `confirmation_by_timeout_refused`.

  `false` requires nothing.

### 3.6a Organisation requirements

A grant may require that the account owner's linked identity at a vendor belongs to an
organisation, and optionally to a group in it or holds a role. Each is a `require` member holding
an object; every member is a string matching the pattern given, and any other member, a missing
organisation member, or a value that is not such a string makes the grant `invalid_grant`.

| Member | Organisation | Group (optional) | Role (optional) |
|--------|--------------|------------------|-----------------|
| `github` | `org_id`: GitHub organisation id, 1–20 digits without a leading zero | `team_id`: team id, same form | `role`: `"admin"` |
| `entra` | `tenant_id`: lowercase GUID | `group_id`: group object id, lowercase GUID | `role`: app role value, 1–100 of `A–Z a–z 0–9 . _ -` |
| `google` | `customer_id`: `C` + 5–20 of `0–9 a–z` | `group_id`: 6–40 of `0–9 a–z` | — |
| `claude_org` | `org_id`: lowercase UUID | — | — |
| `openai_org` | `org_id`: `org-` + 8–64 letters and digits | — | — |

Ids are immutable ids, never names or slugs. Each present member is one requirement
`{ provider, org, group?, role? }` (provider is the member name); all of them must hold.

- If `context.confirmation` is an object with `orgs: true`, integer `iat` and `exp`,
  `now + 60 ≥ iat` and `now − 60 < exp`, the requirements hold (devicebasedauth.org checked them
  when it signed the confirmation, credential.md §9).
- Otherwise the grant is online-only (§3.7). Online, a requirement holds when `context.memberships`
  has a record with `member: true` and the same `provider` and `org`, the same `group` (a record
  without `group` for a requirement without one), and, when the requirement names a `role`, the
  same `role`. A requirement without a role accepts a record with one. If any requirement does not
  hold → `org_membership_required` (once).

**ChatGPT workspace (`require.chatgpt_workspace`, OA10 §13.2).** A string of 4–128 characters
matching `^[A-Za-z0-9._-]{4,128}$` (anything else is `invalid_grant`). Checked **offline** against
`context.chatgpt_workspace` (which verifiers populate ONLY from mTLS-verified ChatGPT request
metadata when a connector token's `cnf.ca` binding passed; never from unauthenticated headers).
Missing or mismatched → `chatgpt_workspace_required` (reported after `org_membership_required` and
before `gate_required`).

### 3.7 Online-only constraints

If a grant would otherwise pass but has `limits.uses`, `require.online: true`,
`require.step_up: true`, `require.gates` or an organisation requirement not covered by a
confirmation (§3.6a), or the action's policy requires gates (§3.8), or only
its `net.client.addresses.webhook` could still allow the address (§3.10), and the evaluation is
not online, it fails with `online_required` (and the overall result reports
`online_required: true` when that is the only reason any grant failed).

### 3.8 Audience policy

An audience's action catalog entry may carry a gates policy, which applies to every credential
used for that action, old or new:

```json
{ "action": "cronly:jobs:delete", "description": "Delete a job",
  "gates": { "require": true, "kinds": ["webauthn", "dba-device"], "fail_open": false } }
```

Verifiers pass the entry for the requested action as `context.policy`. Only its `gates` object is
read, and only these members:

- `require: true` — a grant counts only if one of its gate entries (with `step_up` as the owner
  entry) consists of gates whose kinds are all listed in `kinds` (any kind when `kinds` is not a
  list; `owner` is of kind `owner`; a gate whose kind is not in `context.gate_kinds` is of no
  kind). Otherwise, online, the grant fails with `gate_required`. Gate kinds are known only to
  devicebasedauth.org, so offline the grant is online-only (§3.7), with or without gates.
- `fail_open: false` — an allow by timeout counts as a deny for this action: confirmations with
  `by_timeout` other than `false` fail with `confirmation_by_timeout_refused` (§3.6), and the gate
  engine answers `by_timeout_refused` for gate entries that would pass by timeout.

- `all` — one to three separate requirements, in place of `kinds`:

```json
{ "action": "example:records:delete", "description": "Delete a record",
  "gates": { "require": true, "kinds": [],
    "all": [ { "kinds": ["webauthn"] },
             { "kinds": ["circle"], "approvals": 3, "people": 2, "min_wait_s": 300, "others_only": true } ] } }
```

  Each requirement must be met by an entry of its own: no entry meets two of them, and entries that
  have a gate in common count as one, since that gate could answer both. Every choice of entries is
  tried, so their order does not matter and one that could meet two requirements is left for the one
  that needs it. An entry meets a requirement when **every** gate in its `any` does, because any of
  them may be the one that answers. A gate does when its kind is in `kinds` (required) and, for each
  other member given:

  | Member | The gate |
  |---|---|
  | `approvals` | needs at least this many approvals: `approvals` in the context, 1 when it has none |
  | `people` | needs at least this many of them from people: `people` in the context, 0 when it has none |
  | `min_wait_s` | is never settled sooner: the longer of its own `min_wait_s` and the entry's, 0 when neither has one |
  | `others_only: true` | says `owner_votes: false`: the account's owner is not one of those who approve |

  Otherwise, online, the grant fails with `gate_required`. A requirement that cannot be read in full
  (no list of `kinds`, a number that is not a whole number, a member not in this table) is met by
  nothing, and so is an `all` that is not a list of one to three.

An `identity` gate ([identity-checks.md](identity-checks.md)) has the same numbers as a circle and answers
another question, so neither meets a requirement that names only the other. A site that wants both
asks for both: `[{ "kinds": ["circle"], … }, { "kinds": ["identity"], … }]`.

A policy with `all` always carries `require: true` and `kinds: []`. An evaluator from before `all`
then finds no accepted kind and refuses, instead of asking for less than the site wants;
devicebasedauth.org adds both itself. The numbers are those in force when the decision is made: a
circle that was weakened stops meeting the policy when the change takes effect. `all` says nothing
about silence, so a site that wants each approval given also sets `fail_open: false`.

Account owners can add gates but never remove an audience's requirement.

### 3.9 Reason order

Reasons are reported in the order of this document, except that the `net` reasons of §3.10 come
right after those of `where` (§3.4) and before `limits`; `confirmation_*` come after
`verified_boot_required`, then `org_membership_required`, then `chatgpt_workspace_required`, then `gate_required`, then `online_required`.

### 3.10 `net` (vocabulary 2)

Rules about the *connection* a request arrives on rather than the place it comes from: from
which addresses, through which relays, and how far away in round-trip time. Design:
[done/network_constraints.md](../done/network_constraints.md). Network rules are evidence about
the connection, not proof of identity; the device key still proves who is talking.

```json
"net": {
  "client": {
    "addresses": { "of": "peer", "cidrs": ["203.0.113.0/24"],
                   "lists": [{ "id": "adl_OFFICE0001", "uri": "https://status.devicebasedauth.org/v1/addresses/adl_OFFICE0001" }],
                   "dns": { "names": ["vpn-egress.example.com"], "dnssec": true }, "webhook": "gate_ADDRHOOK1" },
    "route": { "relays": ["dev_RELAYHQ001"], "min_hops": 1, "max_hops": 2, "require_attested": true },
    "latency": { "max_rtt_ms": 40, "samples": 1, "reuse_s": 60 }
  },
  "server": { "addresses": { "cidrs": ["198.51.100.0/24"] }, "latency": { "max_rtt_ms": 80 } }
}
```

`net` needs `client` or `server`; each needs at least one of `addresses`, `route`, `latency`, and
every one present must pass. **Verifiers evaluate only `client`.** `server` binds the device's own
SDK or CLI (which checks the relying party before sending), is validated like the rest, and is
ignored by verifiers: a relying party never treats a device's report about the server as a
reason to allow. How devices check it (server keys, the timed `dba-rtt+jwt` echo, what each
client can enforce): spec/net-server.md.

**Shape** (anything else is `invalid_grant`; unknown members at any level are
`unknown_constraint:net.…`):

- `addresses`: `of` (`"peer"`, the default, or `"origin"`, which needs a `route` in the same
  direction and is not allowed in `server`) and at least one source: `cidrs` (1–64 CIDR ranges),
  `lists` (1–8 `{ id, uri }`, `id` = `adl_` + 8–64 letters and digits, `uri` an `https://` URL, or
  `http://` on `localhost`, `127.0.0.1` or `[::1]` for local development, of at most 512 characters), `dns` (`names`: 1–16 lower-case host names of two or more labels whose
  last label is not all digits, at most 253 characters; `dnssec`: boolean), `webhook` (a gate id,
  `client` only). `cidrs`, `lists` (by `id`), `names` and `relays` have no duplicates.
- `route`: `relays` (1–16 device ids `dev_` + 8–64 letters and digits), `min_hops` and
  `max_hops` (integers 1–4, defaults 1 and 4, `min_hops ≤ max_hops`), `require_attested`
  (boolean). Relays, hops and how a verifier checks them: spec/relays.md.
- `latency`: `max_rtt_ms` (integer 1–5000, required), `samples` (1–5), `reuse_s` (0–300).
  `samples` and `reuse_s` tell the verifier how to measure (the minimum of `samples` timed
  challenges; a passing measurement reused for `reuse_s` for the same key and peer address); the
  evaluator compares only the result.

**Context.** The verifier resolves everything that needs I/O first, so evaluation stays pure:

| Field | Meaning |
|-------|---------|
| `location.network.ip` | The peer address, from the platform (`CF-Connecting-IP`, the socket), never a header the client sets |
| `location.network.rtt_ms` | The measured round trip in milliseconds (a number ≥ 0), or absent |
| `address_lists` | `{ <list id>: { cidrs, ver } }` for lists the verifier holds a current copy of; any other value, or no entry, means unavailable |
| `dns` | `{ <name>: { addrs, dnssec } }` for names that resolved; any other value, or no entry, means unresolved |
| `address_webhook` | Online only: `{ <gate id>: true }` when the webhook allowed this address |
| `route` | `{ relays: [<relay device id>, …] in hop order, origin: <address hop 0 recorded>, attested: [<boolean per hop>] }` after the verifier checked the hops |
| `route_error` | A reason (`[a-z0-9_]{1,64}`) the verifier could not accept the hops, e.g. `egress_mismatch` |

**Checks on `client`, in this order:**

1. `addresses`. The address is the peer address, or `route.origin` for `of: "origin"`. Missing →
   `address_unavailable`. Otherwise the sources form a **union**: the address is allowed when it is
   inside one of `cidrs`; or inside one of the `cidrs` of an available list; or the same address
   (compared as numbers, so `2001:DB8::1` equals `2001:db8:0::1`; families never match) as one of
   the `addrs` of a resolved name, whose `dnssec` is `true` when `dns.dnssec` is `true`.
   If none allows it and there is a `webhook`:
   offline, the grant becomes online-only (§3.7) instead of failing here; online, the webhook's
   answer `true` allows. Otherwise `address_not_allowed`, followed by one informational reason
   per source that could not be consulted: `address_list_unavailable:<id>` for each unavailable
   list, then for each name `dns_unresolved:<name>` or (resolved but not validated where `dnssec`
   is required) `dns_unvalidated:<name>`.
2. `route`. A `route_error` other than absent or `null` → `route_invalid:<route_error>`
   (`route_invalid:malformed` if it is not a string matching `[a-z0-9_]{1,64}`). Otherwise no `route` object with a `relays` list →
   `route_required`. Otherwise, each that applies: hop count outside `min_hops`…`max_hops` →
   `route_invalid:hop_count`; `require_attested` and `attested` is not one `true` per hop →
   `route_invalid:relay_not_attested`; a relay not in `relays` → `route_relay_not_allowed`.
3. `latency`. `rtt_ms` missing, not a finite number or negative → `rtt_required` (the verifier must
   challenge the device and try again); greater than `max_rtt_ms` → `rtt_exceeded`.

`where.networks` is unchanged and evaluated with `where`. Old (vocabulary 1) verifiers deny any
grant with `net` as `unknown_constraint:net`, so `net` fails closed everywhere.

**What each rule is worth.** Address rules are as strong as the address the verifier sees: anyone
who controls an allowed address, or a VPN exit inside an allowed range, passes. DNS names are as
strong as the resolver (`dnssec: true` makes an unvalidated answer deny). A route proves the
request passed the relays, not that the relays are honest; relays are revocable DBA devices.
Latency bounds distance, not possession: it stops a credential relayed from far away, not a
stolen key used nearby, and it is only ever an upper bound, because a device can always answer
later but never sooner.
