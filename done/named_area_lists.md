# Named area and hours lists

Status: **done 2026-12-18** (approved by the owner the same day). Task `^named-area-lists` in
[TASKS.md](../TASKS.md); requested by the CVE portal ([cve_portal_requests.md](../todo/cve_portal_requests.md)).

## Why

A geofence (`where.areas`) or opening hours (`when.windows`) are copied into every credential.
Changing them means reissuing every credential. Address lists (spec/credential.md §7a) solved the
same problem for network ranges: the grant names a signed list that the issuer publishes, and
verifiers fetch it. Area lists and hours lists do the same for places and times.

## Design

Two list kinds, published like address lists (signed by an issuer key, `max-age=60`, re-signed
every 20 hours for 13 months after the last change, tombstone on delete, never rolled back):

| Kind | Id | `typ` | Published at | Body |
|------|----|-------|--------------|------|
| Area list | `arl_…` | `dba-areas+jwt` | `/v1/areas/<id>` | `areas`: 1–256 circles or polygons (evaluation.md §3.4), at most 2,048 polygon corners |
| Hours list | `hrl_…` | `dba-hours+jwt` | `/v1/hours/<id>` | `tz` and `windows`: 1–64 windows (evaluation.md §3.3) |

Grants name them with `{ id, uri }`, as `net.client.addresses.lists` does:

- `where.lists` (1–8 area lists). They join the place union (`countries`, `regions`, `areas`),
  for either source. If nothing matches: `outside_location:<source>`, then
  `area_list_unavailable:<id>` for each list the verifier could not get.
- `when.lists` (1–8 hours lists). They join `windows` in a union: the time must be inside a
  window of the grant (in `when.tz`) or of an available list (in that list's `tz`). If not:
  `outside_time_window`, then `hours_list_unavailable:<id>` for each unavailable list.

Both need vocabulary 2. The verifier resolves the lists before evaluating, into
`context.area_lists` (`{ id: { areas, ver } }`) and `context.hours_lists`
(`{ id: { tz, windows, ver } }`). A copy whose body does not validate is unavailable.

**Changes.** Creating a list widens nothing (only a credential naming it does, and issuance checks
the list is the account's own). Replacing a list with a subset of its entries (narrowing) needs
nothing more. Any other replacement, or a delete, needs a recent sign-in, as address-list changes
do.

**Prices** (proposed, at the floor, for the owner to set): like `address_list` and
`address_list_day`, per list rather than per 1,000 entries, since bodies are small.

## Slices

- [x] NL1: format and evaluator in the JS, Python and Go verifiers; vectors; spec (lists.md §2). Done 2026-12-18; issuance refuses named lists until NL3 (`unknown_area_list`, `unknown_hours_list`).
- [x] NL2: verifiers fetch, check and cache lists (a shared resolver for all three list kinds). Done 2026-12-18: `createPublishedListResolver` (JS), `PublishedListResolver` (Python, Go); options `areaLists`/`hoursLists`, `area_lists`/`hours_lists`, `DisableNamedLists`.
- [x] NL3: service: `/api/v1/area-lists`, `/api/v1/hours-lists`, publishing, re-signing,
  issuance checks, prices and cost counts. Done 2026-12-18: `src/api/named-lists.js`,
  `src/services/named-lists.js`, `account/named-lists.js`; a replace that only removes entries
  needs no recent sign-in; online decisions (`/authorize`, dba:* scope checks) read R2; tests in
  `src/named-lists.test.js` and `src/cost-counts-lists.test.js`.
- [x] NL4: CLI (`dba area-lists`, `dba hours-lists`), docs page, OpenAPI, examples. Done 2026-12-18: `packages/cli/commands/named-lists.js`, `frontend/docs/named-lists.html`, `docs/examples/named-lists`.
