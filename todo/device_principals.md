# Devices as principals: devices authenticating and authorizing each other

Status: **draft, waiting on the owner's answers to the open questions (§7)**. Nothing here is built.
Written 2026-12-20 from a review of the code and specs at that date; written to be picked up cold.
No tasks are in TASKS.md yet: add them (one per DP item, §5) once §7 is answered.

## 1. Why

DBA's premise is that the *device* is the target of both authentication and authorization: a
device is authenticated as that device (not as its operator), and that device is authorized for
specific purposes. A "device" is anything holding its own key, so one phone can hold several (a
browser profile, an app, a CLI) that share nothing and are different devices to DBA.

DBA therefore needs to let:

1. devices authenticate **each other**, and
2. owners manage what each device is authorized to do, including "this device and only this one".

Driving example, a login to a hidden web portal:

1. A device on the owner's phone (P) is allowed to send a login request *for the owner's laptop*
   through SubEtha. That ability was granted to P specifically.
2. A device in the portal (W) is allowed to monitor the SubEtha login-request channel.
3. A device on the laptop (L) is allowed to log in to the portal. That ability was granted to L
   specifically.

## 2. What DBA does today

Strong on the device side of **device → site**:

- Every credential is bound to a key its device generated (`cnf.jkt`, DPoP on every request,
  hardware attestation where possible), so separate programs on one machine are separate devices.
- Grants are per device credential: actions, resources, time, place, network, limits, gates
  (spec/evaluation.md). Each device is revocable on its own.
- A device can approve another device's actions (`dba-device` gates, done/additional_gates.md),
  delegate narrower credentials (`dba:credentials:issue`, one level), and sign caller-chosen
  statements (spec/credential.md §10).

## 3. Gaps

Evidence is from the code at 2026-12-20.

**G1. The verifier is always a site, never a device.** A credential's `aud` must be a registered
audience: a DNS name or `localhost` (`AUDIENCE_NAME`, `src/durable-objects/registry-do.js`) with an
action catalog, registered by proving control of the host (spec/audience-setup.md, domain-proof.md;
`validateIssue` in `src/services/credentials.js` refuses anything else). So a device cannot be an
audience, and a site/device without a public host (the hidden portal) cannot be one either.

**G2. Authentication is one-way.** The presenter proves its key (DPoP); the verifier proves nothing
in DBA terms. TLS proves a domain, and `net.server` checks a server's addresses, latency and route
(spec/net-server.md), but no verifier presents a DBA credential. L cannot check that it is talking to
the portal's authorized device W rather than a look-alike.

**G3. Proofs assume HTTP.** DPoP binds `htm`/`htu`, so it works only for a request to a URL. A
request that travels as a message (P → SubEtha → W) has no URL. Statements (§10) are transport-free,
but their `aud` must again be a registered audience, they name no action, and replay protection is
left to each relying party. Today W could only trust SubEtha's word that the publisher held
`subetha:publish`; it cannot check end to end that P was allowed to ask for *L's* login.

**G4. "Sign in with DBA" authenticates the account, not the device.** The OIDC ID token's `sub` is
the account (`src/api/oidc.js`, `oidcAuthorize` and the token endpoint); `dev`/`cid` are extra
claims and absent for a browser session. No grant is checked: any signed-in session or any device of
the account can sign in to any registered client. "L, and only L, may log in to the portal" cannot be
expressed for OIDC sign-in. (Device-bound sessions, master_plan §9.2 Stage B, do check grants, but
only for sites that verify each request themselves.)

**G5. Grants cannot name other devices, and nothing says "only this device".** `resources` are
free-form strings, so "requests for laptop L" is a convention each site invents. There are no named
sets of devices, no way to cap how many devices hold an action, and no way for a verifier to ask
which devices hold it.

**G6. Only the device's own account can authorize it.** Any account may give its own devices any
action in any registered audience's catalog; the relying party maps `acct` to its own account and
keeps its own access list. `createVerifier` has no option to accept only certain accounts or
devices. Fine for one owner who checks `acct`; no help when the portal's owner and the laptop's owner
differ.

## 4. The driving example once this plan is built

1. The owner creates a **private audience** `portal` (DP1): no DNS name, catalog
   `portal:sign-in` and `portal:login:request`, usable only by the owner's own devices.
   They create a **role** `portal-monitors` with at most one member (DP5).
2. P's credential: `subetha:publish` on `@me/login`, and `portal:login:request` with resource
   `device:<L's cid>`.
3. W's credential: `subetha:subscribe` on `@me/login`; W is the one member of `portal-monitors`.
4. L's credential: `portal:sign-in` on the private audience `portal`.
5. P publishes a **device message** (DP3) `{ act: "portal:login:request", res: "device:<L>",
   to: "role:portal-monitors" }` signed by its own key, with its credential, through SubEtha. W
   checks the message itself (credential, revocation, grant, addressee, replay) and records a
   pending login for L. SubEtha is only a carrier.
6. L opens the portal. **Peer authentication** (DP2): L proves it is L and holds `portal:sign-in`;
   W proves it is a member of `portal-monitors`, so L knows it reached the real portal. W matches
   the pending request and starts a session bound to L's credential, which ends when L is revoked.

## 5. Deliverables

Each item is one task, in this order; every one ships with spec text, conformance vectors (JS,
Python and Go verifiers), CLI and SDK support, a CI-run sample and docs, as the conventions require.

### DP1. Private audiences (account-scoped, no DNS)

- An account registers an audience named `<account>/<name>` (needs no domain proof; the name is
  unique within the account). Its catalog works like any other.
- `validateIssue` refuses its actions for credentials of any other account (closes G6 for the
  single-owner case without verifier changes).
- Verifiers configured with such an audience also require `acct` to be the owner's.
- Old verifiers are unaffected: they only check that their own audience is in `aud`.
- Pricing: registration is an existing audience operation; check counts in `OPERATIONS`.

### DP2. Peer authentication (mutual, any transport)

- A three-message handshake of compact JWS, `typ: dba-peer+jwt`, each signed by a device key and
  sent with that device's credential: A sends a random challenge; B answers with its credential and
  a peer proof over `{ chal_a, chal_b, aud, iat }`; A answers with its own over `chal_b`. `aud` is
  the other side's audience, device (`device:<cid>`) or role (`role:<id>`).
- Each side verifies the other's credential (signature, status list, `aud`), key match, both
  challenges and freshness, then evaluates the other's grants for the action it claims. Optional
  channel binding (a TLS exporter or an ECDH public key) so the result covers the channel.
- Over HTTP it reuses DPoP for the client half; the server half is two response headers
  (`DBA-Server-Credential`, `DBA-Server-Proof` signed over the client's DPoP `jti`), so existing
  sites can add server proof without changing requests.
- `packages/verify`: `createPeer({ credential, key, audience })` with `hello`, `answer`, `finish`;
  ports and vectors (`spec/vectors/peer.json`); `dba peer connect|listen` in the CLI.

### DP3. Device messages (authorization that travels through relays and queues)

- `typ: dba-message+jwt`, signed by the sending device's key, header carries `cid` and `jwk` (as
  statements do). Claims: `act`, `res?`, `to` (audience, `device:<cid>` or `role:<id>`), `iat`,
  `exp` (at most 10 minutes later), `jti`, and `body` or `body_sha256`.
- The receiver verifies the credential, that `to` names itself, evaluates the sender's grants for
  `act`/`res` (offline; online-only grants via `/authorize`), and keeps `jti` until `exp`
  (`ReplayCacheDO` or the in-memory cache).
- SubEtha carries it unchanged (a sibling-repo change, §7 Q6); it may also accept it as the publish
  authorization so one signature serves both.
- Statements stay for payloads a relying party defines; messages are DBA's own authorization
  envelope.

### DP4. Device sign-in

- A reserved action per audience, `<namespace>:sign-in`, that catalogs may list.
- An OIDC client setting `subject: "device"`: sign-in then needs a device credential (no browser
  session) whose grants allow `<namespace>:sign-in` with all its constraints and gates; the ID
  token's `sub` is the device (a pairwise id derived from `cid`, stable across renewal and
  rotation) and `acct` stays a claim. Clients without the setting are unchanged.
- `site` helpers in `packages/verify` for device-bound sessions (Stage B) start a session only for a
  credential holding `sign-in`, and end it on revocation.

### DP5. Roles: named sets of devices, and exclusivity

- An account defines roles (`role_…`): a name, members (credentials by `cid`) and
  `max_members` (1 = exclusive). Changes are prepaid operations and audited.
- Roles are published as signed lists beside the status lists (as address lists are,
  spec/lists.md), so verifiers resolve `role:<id>` in `aud`, `to` and `resources` offline, cached.
- Adding a member to a full role is refused (or, if the owner chooses, replaces the old member;
  §7 Q3).
- An "who can do what" view: per action and role, the devices that hold it, on the dashboard and
  `GET /api/v1/authorizations`.

### DP6. Grants from the resource's owner (only if §7 Q1 says other accounts matter now)

- An audience owner may require approval of credentials of other accounts that ask for its actions
  (an issuance gate owned by the audience), or list accepted accounts/devices in the catalog record,
  which `createVerifier` enforces.

### DP7. The driving example, end to end

- `docs/samples/device-to-device/`: three CLI devices (phone, portal, laptop) and a local SubEtha
  (or `scripts/fake-tally-server.mjs`-style fake), run in CI.
- A docs page "Devices that trust each other", linked from the docs index, and rewritten intro
  text in master_plan §1–2 so device-to-device is a first-class use, not an aside.
- Service conformance cases (packages/service-conformance) for DP1, DP4 and DP5.

## 6. Money

Offline checks (peer proofs, messages, role lists from cache) are free. New paid operations:
private-audience registration (existing price), role create/change (like a named-list change), role
list publishing (like status lists), and device sign-in (existing sign-in price). Each gets its counts
in `OPERATIONS` and `src/cost-counts.test.js` and must pass the price-floor test.

## 7. Open questions for the owner

1. **One owner or several?** In the driving example, are P, W and L always in one DBA account? If
   a portal owned by one person must admit another person's laptop, DP6 moves up and DP1 changes.
2. **How is the hidden portal named?** Does it have a DNS name it can prove (then it can register
   an ordinary audience today), or none (then DP1 is required)?
3. **Exclusivity:** when a role is full, refuse the new member, or replace and revoke the old one?
4. **Sign-in subject:** for clients that opt in, should the ID token's `sub` be the device, or stay
   the account with the grant check added?
5. **Transports beyond HTTP and messages:** do you also want local channels (QR code, Bluetooth,
   local network) between phone and laptop, or are HTTP and SubEtha enough for now?
6. **SubEtha:** may this plan propose changes in subetha.us (carry `dba-message+jwt`, accept it as
   the publish authorization), or must SubEtha stay unchanged?

## 8. Not in scope

Server-held device keys (D1 stays), delegation chains deeper than one level, and any weakening of
"deny by default".
