# Roles

Status: in production once deployed. Part of [todo/device_principals.md](../todo/device_principals.md)
DP5. Implemented by `packages/verify/src/roles.js` and the Python and Go verifiers; vectors in
[`vectors/evaluation.json`](vectors/evaluation.json) (the cases named `role:`).

A **role** is a named set of devices that an account defines. Name it where a job matters and the
device doing it may change: "the server that lets people in", "the laptops this phone may vouch for".
Its members are [device key ids](device-key-ids.md), and they may belong to anyone.

## 1. The published role

The issuer publishes each role as a compact JWS, cached and checked exactly as an address list is
([lists.md](lists.md) §1), with header `typ: "dba-role+jwt"`:

```json
{ "iss": "https://devicebasedauth.org", "sub": "https://status.devicebasedauth.org/v1/roles/role_…",
  "id": "role_…", "ver": 4, "iat": 1795000000, "exp": 1795086400,
  "max_members": 1, "members": ["dk_…"] }
```

- `id` is `role_` and 8 to 64 letters or digits.
- `max_members` is 1 to 1000; 1 makes the role **exclusive**. `members` holds that many device key ids
  or fewer, possibly none, each once. A verifier treats a copy that breaks these rules as unavailable.
- A deleted role is a tombstone (`"deleted": true`, `"members": []`).
- It is readable by anyone who has its address. The owner's name for it is not in it.

**Where it is.** A role is named by id alone, as `role:<id>`. A verifier finds it beside the status
list of the credential it is checking: `status.status_list.uri` with its ending `/lists/<n>` replaced by
`/roles/<id>`. The credential is signed by the issuer, so the sender cannot point elsewhere.

## 2. What a role can stand for

- **In a grant's `resources`**, `role:<id>` covers every resource `device:<dk>` whose device holds the
  role, and the resource `role:<id>` itself. When such a resource is not covered and a role named by the
  grant could not be read, the reasons are `resource_not_granted` and then `role_unavailable:<id>` for
  each such role, in order. A verifier reads at most 8 roles for one credential.
- **In a device message's `to`** ([messages.md](messages.md)), `role:<id>` names whichever devices hold
  it. A receiver lists the role among its names only while the role lists it: `readRole(id, credential)`
  answers that from any credential of the same issuer.

An account may name another account's role: a grant says what the sender may ask for, and only the
role's owner says who is in it.

**Exclusive means one at a time in the published role**, not a lock. After a change, a verifier may use
its old copy until `max-age` passes (60 s) and for up to 10 minutes more while it cannot fetch a new one.
Work that must never be done twice needs its own lock.

## 3. Keeping roles

| Call | What it does |
|------|--------------|
| `GET /api/v1/roles`, `GET /api/v1/roles/{id}` | The account's roles; one with its members and the live credentials naming it. `roles:read`. |
| `POST /api/v1/roles` | `{ name, max_members?, members? }`: one device unless said otherwise, and none to start. `roles:write`. |
| `PUT /api/v1/roles/{id}` | Replace all of it. Needs a recent sign-in unless it only removes devices or lowers `max_members`. |
| `PUT /api/v1/roles/{id}/members/{dk}` | Add one device. Needs a recent sign-in or an API key; a device asks the owner to approve exactly that (a change request of kind `role_member_add`). |
| `DELETE /api/v1/roles/{id}/members/{dk}` | Remove one device. Needs neither. |
| `DELETE /api/v1/roles/{id}` | Delete the role. Needs a recent sign-in. |
| `GET /api/v1/authorizations` | Who can do what: per action, the devices whose live credentials from this account grant it; per role, its devices. `credentials:read`. |

Adding to a full role is refused (409 `role_full`) until a device is removed; nothing is removed for you.
Changes are audited (`role.created`, `role.replaced`, `role.deleted`) and charged as list changes are
(`address_list`, and `address_list_day` for each day they extend its 13 months of publishing).
