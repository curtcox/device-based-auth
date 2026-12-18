# Staged audience provisioning

Status: **done 2026-12-18 (SP1, SP3 and SP4; SP2 not wanted).** Owner answers at the end of this file. Docs: /docs/staging.html; sample docs/samples/staging-audience.sh. Task
`^stage-provisioning` in [TASKS.md](../TASKS.md), requested by the owner
([owner_requests.md](../todo/owner_requests.md)). The slices at the end are proposed tasks.

## The ask

A staging operator (a person or an agent in CI) should set up one audience, such as
`staging.example.com`, from a CLI or MCP client:

1. prepare and show the domain proof, the catalog and the webhook changes;
2. hand off to the owner for any ceremony (a passkey, a reverification) or billed write;
3. resume from whatever state that left;
4. read and revoke staging's own credentials;

all without account-wide key management, without a private JWK or API key leaving the operator's
machine, and without touching production.

## What exists today

| Step | REST | MCP | CLI |
|------|------|-----|-----|
| Domain proof | Checked inside `POST /api/v1/audiences` (`https://<name>/.well-known/devicebasedauth.json` must hold `{"account": …}`, else `403 domain_unverified` naming the file) | none | none |
| Create / change audience (catalog, revocation webhook, redirect URIs) | `POST /api/v1/audiences`, `PATCH /api/v1/audiences/:name` (`dba:audiences:write`, billed `audience`, `?dry_run=1`) | none | none |
| Read audience | `GET /api/v1/audiences/:name` (public), `/usage` (`audiences:read`) | none | none |
| Test webhook | `POST /api/v1/audiences/:name/webhook-test` | none | none |
| Gates (passkey, webhook gates incl. address `purpose`) | `/api/v1/gates` (`gates:write`, needs recent sign-in); WebAuthn creation happens at the owner's authenticator | `list_gates` | `dba gates` |
| Reverify | `POST /api/v1/session/reverify` (dashboard session) | none | none; a `403 reverification_required` names what to do |
| Credentials | `credentials:read`, `credentials:issue`, `credentials:revoke` | `list_credentials`, `get_credential`, `request_enrollment`, `revoke_credential` | `dba enroll`, `dba list`, `dba revoke` |
| API keys | `/api/v1/keys`: **dashboard session only**, recent sign-in | none | none |

Facts that shape the design:

- **A device grant can already be narrowed by `resources`** (`spec/evaluation.md` §3.2), and
  `canAccess` passes a route's resource to the evaluator, but only for routes that declare
  `resource` in `API_ROUTES`. The audience routes do not, so `dba:audiences:write` today means
  *every* audience of the account. `POST /api/v1/audiences` carries the name in its body, so it
  would need its own check.
- **`credentials:read` and `credentials:revoke` are account-wide.** A credential issued by a
  device records `parent_cid`, and revoking the parent revokes its children, but nothing lets a
  device list or revoke only the credentials for one audience.
- **API keys cannot be made by a device or an API key**, only from a dashboard session with a
  recent sign-in. That is already the right default for staging: the operator never gets key
  management. A device credential is the better staging identity anyway: its private key stays
  in the operator's key store (`dba enroll --key-store`), its grants are readable, it expires, and
  the owner can revoke it.
- **Ceremonies cannot be delegated.** WebAuthn registration and reverification need the owner at
  the authenticator or dashboard. The workflow can only stop, link, and resume.

## Proposed workflow

### The staging identity

The owner approves one enrollment for the operator's machine (`dba enroll --wait 345600` on the
operator's side; approval on the owner's side). Its grants:

```json
[{ "actions": ["dba:audiences:read", "dba:audiences:write"], "resources": ["staging.example.com"] },
 { "actions": ["dba:credentials:read", "dba:credentials:revoke"], "resources": ["audience:staging.example.com"] },
 { "actions": ["dba:gates:read"] }]
```

with `limits.spend_usd_per_month` small enough for a few audience changes. No `dba:session`,
no `dba:gates:write`, no `dba:credentials:issue` on other audiences, so production is out of reach
by construction, not by care. Best of all, staging gets a **separate DBA account**: its own
balance, gates and audit, with the production account's audience untouched. The workflow works
either way; the resource limits matter when one account holds both.

### `dba audiences plan | apply | status`

A desired-state file, kept in the site's repository:

```json
{ "name": "staging.example.com", "description": "Example (staging)",
  "catalog": [{ "action": "example:report:submit", "gates": { "require": true, "kinds": ["passkey"] } }],
  "revocation_webhook": "https://staging.example.com/hooks/dba", "redirect_uris": ["https://staging.example.com/auth/callback"],
  "needs_gates": [{ "kind": "passkey" }] }
```

- **`plan FILE`** reads, writes nothing, and prints what `apply` would do:
  - the domain proof file to publish and whether `https://<name>/.well-known/devicebasedauth.json`
    already holds this account (fetched by the CLI, so it also works before the audience exists);
  - whether the audience exists, and if so whether this account owns it;
  - a diff of catalog, webhook and redirect URIs against `GET /api/v1/audiences/:name`;
  - the price from `?dry_run=1`;
  - which steps need the owner (a missing passkey gate, a billed write the credential's spend
    limit does not cover, a `reverification_required`), each with the dashboard link to do it.
- **`apply FILE`** performs the steps the credential may do, in order, and stops at the first
  that needs the owner, printing the link and the command to resume (`apply` again). With
  `--wait SECONDS` it polls instead of exiting, like `dba enroll --wait`.
- **`status FILE`** is `plan` without the price: what is done and what is left.

Resuming is just running `apply` again: every step is computed from current state.

### Retries and errors

- **Create** is safe to retry already: its charge has a fixed id (`audience-<name>`), so a repeat
  is not charged again, and the registry answers `409 audience_exists`. `apply` treats that as
  done when the audience is this account's and goes on with a `PATCH`. `PATCH` sends the full
  desired values, so repeating it is harmless.
- **Ownership mismatch**: the audience exists and belongs to another account (`GET` shows its
  owner is not this one, and `POST` answers `409 audience_exists`) → `plan` says so and `apply`
  refuses. A domain proof file
  naming another account → `plan` shows both ids and the file to change.
- **Production untouched**: the CLI refuses a file whose `name` is outside the credential's
  `resources`, before any request. The server refuses it as well once slice SP1 lands.
- **Partial apply** (catalog written, webhook test failed): `status` shows exactly that.
  The next `apply` continues from it.

### MCP

The same three operations as tools, `plan_audience` (read-only) and `apply_audience`
(destructive hint, client confirmation), taking the desired state as input. MCP clients
reach DBA through the account's OAuth grant. That grant is not resource-limited today, so
`apply_audience` should only be offered to a device credential's MCP session, or once OAuth grants
can carry resources.

## Slices (proposed)

- **SP1, resource-scoped audience routes (done 2026-12-18; audience changes also count against the grant's `limits.spend_usd_per_month`):** declare `resource: 'name'` on `PATCH`,
  `/usage` and `/webhook-test`. `POST` checks the body's name against the device's grant
  resources with `canAccess(auth, 'audiences:write', name)`. A test should show a staging
  credential cannot touch another audience. Small; no format change.
- **SP2, audience-scoped credential reads and revocation:** `credentials:read` and
  `credentials:revoke` with resources `audience:<name>` see and revoke only credentials whose
  `aud` lists that audience only. List and revoke filter in the account's object, and a
  revoke-all names the audience. Medium; touches revocation, so it needs careful tests.
- **SP3, `dba audiences plan|apply|status` (done 2026-12-18)** in `packages/cli`, with the desired-state format
  documented, a docs page "Staging an audience" and an executed example using a `*.localhost`
  audience (local mode skips the domain proof).
- **SP4, MCP tools (done 2026-12-18, ^staging-mcp-tools)** `get_audience`, `plan_audience`, `apply_audience`, after SP1.
  They share `packages/cli/audiences-run.js` with the CLI. `apply_audience` is not offered to OAuth
  sessions and refuses them (`device_credential_required`); (owner confirmed 2026-12-18); the Worker leaves the proof file
  unchecked in `plan_audience`, and registration checks it.

SP1 and SP3 alone cover a site whose staging is its own DBA account. SP2 matters
only when staging and production share one.

## Open questions for the owner

Answered by the owner 2026-12-18 in session:

1. One account or two for a site's staging? **Two**: staging is normally its own DBA account.
2. Is SP2 worth building? **Not now**: staging uses the owner's revocation. Build SP1 and SP3.
3. Should `apply` ever pay for writes? **Yes, within the credential's spend limit**
   (`limits.spend_usd_per_month`); a billed write beyond it is handed to the owner.
4. Should OAuth sessions get `apply_audience`? **No** (confirmed 2026-12-18): their grants name
   scopes, not audiences; it stays refused with `device_credential_required`.
