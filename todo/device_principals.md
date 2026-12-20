# Devices as principals: devices authenticating and authorizing each other

Status: **draft**. Nothing here is built. Written 2026-12-20 from a review of the code and specs at
that date; written to be picked up cold. The owner answered §7 Q1, Q2, Q5 and Q6 on 2026-12-20; Q3
and Q4 are still open. No tasks are in TASKS.md yet: add them (one per DP item, §5) once those two are
answered.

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

**G6. The site's owner cannot be the one who authorizes.** Any account may give its own devices any
action in any registered audience's catalog; the relying party maps `acct` to its own account and
keeps its own access list. `createVerifier` has no option to accept only certain accounts or
devices. A device *can* already hold a credential from another person's account: it starts an
enrollment and whoever signs in to approve it issues the credential from their account
(`src/api/enrollments.js`), and the device can revoke that credential itself
(`src/api/credentials.js`). But nothing stops other accounts granting the same actions, and the same
key gets an unrelated `dev_` id in each account, so a site cannot tell that two credentials are the
same device or whose device it is.

## 4. The driving example once this plan is built

Two people (owner's answer to Q1): Alice runs the portal, Bob owns the phone and the laptop. The
portal has a DNS name Alice can prove (Q2), so it registers as an ordinary audience `portal.example`.

1. Alice sets `portal.example` so that **only her account may grant its actions** (DP1). Its catalog
   has `portal:sign-in` and `portal:login:request`. She makes a **role** `portal-monitors` with at
   most one member (DP5).
2. W (Alice's portal server) holds Alice's credential: `subetha:subscribe` on her login topic; W is
   the one member of `portal-monitors`.
3. Bob's laptop L and phone P each ask Alice for access (DP1): each signs an enrollment request with
   its own key, which carries a link to Bob's own credential for that device, so Alice's approval
   page shows "Bob's laptop" and the credentials she issues say whose device it is. L gets
   `portal:sign-in`; P gets `portal:login:request` with resource `device:<L>` and `subetha:publish`
   on Alice's login topic.
4. P publishes a **device message** (DP3) `{ act: "portal:login:request", res: "device:<L>",
   to: "role:portal-monitors" }`, signed by its own key, with its credential, through SubEtha. W
   checks the message itself (credential, revocation, grant, addressee, replay) and records a
   pending login for L. SubEtha only carries it (DP6). P could instead hand it to the laptop by QR
   code, Bluetooth or the local network (DP7).
5. L opens the portal. **Peer authentication** (DP2): L proves it is L and holds `portal:sign-in`;
   W proves it is the member of `portal-monitors`, so L knows it reached the real portal. W matches
   the pending request and starts a session bound to L's credential (DP4), which ends when Alice
   revokes it or Bob's laptop gives it up.

## 5. Deliverables

Each item is one task, in this order; every one ships with spec text, conformance vectors (JS,
Python and Go verifiers), CLI and SDK support, a CI-run sample and docs, as the conventions require.

### DP1. Grants from the site's owner, to other people's devices

- An audience setting `grantable_by: "owner"` (or a list of accounts): `validateIssue` then refuses
  the audience's actions to credentials of any other account. Existing audiences keep today's
  behaviour (`"any"`). The setting is in the audience's public record, so `createVerifier({ catalog:
  true })` also refuses credentials whose `acct` it does not list, for credentials issued before the
  setting changed.
- **Device identity across accounts.** The device's key is its identity. An enrollment request may
  carry the device's credential from its home account (signed by the same key), and the issued
  credential then carries `home: { acct, cid, name }` checked by DBA, so sites and approvers see
  whose device it is and that two credentials are one device. `device:<x>` references in
  `resources`, `to` and `aud` use the key thumbprint (`cnf.jkt`), which every credential of that
  device shares; rotation keeps working because the home `cid` is stable.
- **The device's owner stays in control.** The home account lists the credentials its devices hold
  from other accounts ("held from others") and can make a device give one up (self-revocation exists;
  this adds the owner's dashboard and API for it). The device's own revocation webhook tells the
  issuing account.
- **Invitations.** Alice can send Bob a link that pins her account and the grants on offer (like the
  `requested_account` pin brokers use), so a stranger's approval cannot be substituted.
- Rent and prices: Alice's account pays for credentials it issues, as today.
- Private audiences without a DNS name are not needed (owner's answer to Q2); add them later only if
  a portal without a provable name appears.

### DP2. Peer authentication (mutual, any transport)

- A three-message handshake of compact JWS, `typ: dba-peer+jwt`, each signed by a device key and
  sent with that device's credential: A sends a random challenge; B answers with its credential and
  a peer proof over `{ chal_a, chal_b, aud, iat }`; A answers with its own over `chal_b`. `aud` is
  the other side's audience, device (`device:<key thumbprint>`, DP1) or role (`role:<id>`).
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
  statements do). Claims: `act`, `res?`, `to` (audience, `device:<key thumbprint>` or `role:<id>`), `iat`,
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

### DP6. SubEtha carries and accepts device messages (sibling repo, owner's answer to Q6)

- subetha.us delivers a `dba-message+jwt` unchanged and shows subscribers which device sent it.
- A publish whose body is a device message may use that message as its authorization (the
  sender's `subetha:publish` grant checked from the message's credential), so one signature
  serves both.
- Work happens in the subetha.us repository; this repo adds the conformance vectors it runs and a
  request note in `integrations/`.

### DP7. Local channels between nearby devices (owner's answer to Q5)

- Carry DP2 handshakes and DP3 messages over a QR code (shown on one device, scanned by the other),
  Bluetooth LE, and the local network (discovery by mDNS, then HTTP), with no DBA server in the path
  once credentials and status lists are cached.
- QR codes hold about 2.9 KB, so a credential may be sent by reference: its `cid` plus a hash, fetched
  from a new public, free, cached `GET /api/v1/credentials/{cid}/public` (credentials are not
  secret, spec/credential.md §1), or from the receiver's cache.
- Samples: a phone app sample (docs/samples/android, ios) and the CLI (`dba peer --qr`, `--ble`,
  `--lan`).

### DP8. The driving example, end to end

- `docs/samples/device-to-device/`: two accounts (Alice, Bob), three CLI devices (phone, portal,
  laptop) and a local SubEtha, run in CI.
- A docs page "Devices that trust each other", linked from the docs index, and rewritten intro
  text in master_plan §1–2 so device-to-device is a first-class use, not an aside.
- Service conformance cases (packages/service-conformance) for DP1, DP4 and DP5.

Order: DP1, DP3, DP2, DP5, DP4, DP6, DP7, DP8. DP1 first because the example needs two owners; DP3
before DP2 because the message format is the smaller half and DP2 reuses its checks.

## 6. Money

Offline checks (peer proofs, messages, role lists from cache) are free. New paid operations:
issuing to another person's device (the existing issue price, paid by the issuer), role create/change (like a named-list change), role
list publishing (like status lists), and device sign-in (existing sign-in price). Each gets its counts
in `OPERATIONS` and `src/cost-counts.test.js` and must pass the price-floor test.

## 7. Questions for the owner

Answered 2026-12-20:

1. One owner or several? **Several**: a portal owned by one person must admit another person's
   devices (DP1).
2. Does the hidden portal have a DNS name it can prove? **Yes**: it registers as an ordinary
   audience; private audiences are dropped.
5. Local channels (QR, Bluetooth, local network)? **Yes** (DP7).
6. May the plan change subetha.us? **Yes** (DP6).

Still open:

3. **When a role is full** (DP5: a role capped at N devices already has N), should adding another
   device be refused until the owner removes one, or should it replace the oldest member and revoke
   that member's place in the role?
4. **Who the sign-in names** (DP4). After "Sign in with DBA", the site keeps the ID token's `sub` as
   "who this is". Today it is the account that issued the credential. Once Alice issues Bob's laptop
   a credential (DP1), that account is Alice's, so Bob's laptop would sign in to her portal *as
   Alice*. The options: `sub` names the device (each device is its own user at the site, linked to
   its owner by a `home` claim); `sub` names the device's home account (Bob), with a `dev` claim for
   the device; or the site chooses per client.

## 8. Not in scope

Server-held device keys (D1 stays), delegation chains deeper than one level, and any weakening of
"deny by default".
