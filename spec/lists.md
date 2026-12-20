# Published lists

Lists a grant names by `{ id, uri }` instead of copying their entries into every credential. The
issuer publishes each list signed; verifiers fetch, check and cache it. Changing a list changes
every credential that names it, without reissuing them. Split from [credential.md](credential.md),
whose §7a and §7b point here.

## 1. Named address lists (credential.md §7a)

A grant's `net.client.addresses.lists` (spec/evaluation.md §3.10) names lists by `id` (`adl_…`)
and `uri`. The issuer publishes each list at its `uri` as a compact JWS signed with an issuer key
(header `typ: "dba-addresses+jwt"`, `kid`), served as `application/jwt` with
`Cache-Control: public, max-age=60`:

```json
{ "iss": "https://devicebasedauth.org", "sub": "https://status.devicebasedauth.org/v1/addresses/adl_…",
  "id": "adl_…", "ver": 7, "iat": 1795000000, "exp": 1795086400,
  "cidrs": ["192.0.2.0/24", "2001:db8:42::/48"] }
```

- `cidrs` holds up to 10,000 IPv4 or IPv6 ranges, sorted and without duplicates.
- `ver` grows by one with every change. A verifier never replaces a copy it holds with one of a
  lower `ver` (no rollback to a wider list).
- `exp` is `iat` + 24 hours; the issuer re-signs a list every 20 hours for 13 months after its
  last change, after which it expires. A deleted list is published as a tombstone
  (`"deleted": true`, `"cidrs": []`, a higher `ver`) that matches nothing, and is removed two
  days later.
- A verifier accepts the document only if the signature verifies with an issuer key, `iss` is the
  issuer, `sub` is the URI it fetched and `id` the id the grant names, and `exp` has not passed
  (60 s skew).
  It uses a copy for at most `max-age` (60 s), may keep using it for up to 10 minutes more while
  fetches fail, and otherwise treats the list as unavailable (`address_list_unavailable:<id>`).

devicebasedauth.org issues grants only for lists of the issuing account, at their canonical URI.
Lists are readable by anyone who holds the URI, which every audience shown the credential has.

## 2. Named area and hours lists (credential.md §7b)

A grant's `where.lists` names **area lists** (`arl_…`) and its `when.lists` names **hours lists**
(`hrl_…`), by `id` and `uri` (spec/evaluation.md §3.3, §3.4). They are published, cached and
checked exactly as address lists (§1), with their own `typ` and body:

| Kind | `typ` | Canonical URI | Body |
|------|-------|---------------|------|
| Area list | `dba-areas+jwt` | `https://status.devicebasedauth.org/v1/areas/arl_…` | `areas`: 1–256 circles or polygons (evaluation.md §3.4), at most 2,048 polygon corners in all |
| Hours list | `dba-hours+jwt` | `https://status.devicebasedauth.org/v1/hours/hrl_…` | `tz` (IANA zone) and `windows`: 1–64 windows (evaluation.md §3.3) |

```json
{ "iss": "https://devicebasedauth.org", "sub": "https://status.devicebasedauth.org/v1/hours/hrl_…",
  "id": "hrl_…", "ver": 3, "iat": 1795000000, "exp": 1795086400,
  "tz": "America/Chicago", "windows": [{ "days": ["mon", "tue", "wed", "thu", "fri"], "from": "08:00", "to": "18:00" }] }
```

A tombstone has `"deleted": true` and an empty `areas` or `windows`; it matches nothing. A
verifier treats a copy whose body is not valid as unavailable (`area_list_unavailable:<id>`,
`hours_list_unavailable:<id>`). Lists change the places and times of every credential naming them
without reissuing it; devicebasedauth.org asks for a recent sign-in for any change that is not
only a removal of entries (done/named_area_lists.md).

Roles, named sets of devices, are published the same way: [roles.md](roles.md).
