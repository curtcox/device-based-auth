# Devices as principals: devices authenticating and authorizing each other

Status: **built** (2026-12-20). Open: publishing SubEtha's side (`^dp-subetha`), the joined
examples it needs (`^dp-joined-rerecord`), the `home_link` price and a radio test of Bluetooth. Written 2026-12-20 from a review of the code and specs at that date;
written to be picked up cold. The owner answered every question in §7 on 2026-12-20. Tasks:
`^device-principals` and its parts DP1–DP8 in TASKS.md.

## 1. Why

DBA's premise is that the *device* is the target of both authentication and authorization: a
device is authenticated as that device (not as its operator), and that device is authorized for
specific purposes. A "device" is anything holding its own key, so one phone can hold several (a
browser profile, an app, a CLI) that share nothing and are different devices to DBA.

DBA therefore needs to let:

1. devices authenticate **each other**, and
2. owners manage what each device is authorized to do, including "this device and only this one".

Two rules from the owner (2026-12-20) shape every item below:

- **Everyone with a say can narrow; nobody can widen what another refused.** A site's owner may
  grant devices its actions themselves, or let any account grant its own devices; either way a
  device's owner can still say "only this laptop logs in for me".
- **Ownership is optional.** A device needs no owner, home account or ownership claim to be
  authorized: "this display may show the restaurant menu" is a grant to a device and nothing more.
  Linking a device to its owner is an extra that lets the owner see and limit what it holds.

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

Two people (§7 Q1): Alice runs the portal, Bob owns the phone and the laptop. The portal has a DNS
name Alice can prove (Q2), so it registers as an ordinary audience `portal.example` with the actions
`portal:sign-in` and `portal:login:request`. Its users are devices (Q4): each device that signs in is
its own user at the portal.

1. Alice makes a **role** `portal-monitors` with at most one member (DP5). W (her portal server)
   holds her credential with `subetha:subscribe` on her login topic, and is that role's one member.
2. Bob's laptop L gets `portal:sign-in`, and Bob's phone P gets `portal:login:request` with resource
   `device:<L>` and `subetha:publish` on Alice's login topic. P cannot sign in: it holds no
   `portal:sign-in`, only the right to ask that L be let in. Who grants them depends on the site's
   setting (DP1):
   - **`grantable_by: "owner"`.** Each device asks Alice (it signs an enrollment request with its own
     key, from an invitation link that pins her account) and Alice approves. If Bob linked his
     devices to his account, Alice's approval page and the credentials show "Bob's laptop", and Bob
     can limit which of his devices may accept grants for `portal.example`.
   - **`grantable_by: "any"`.** Bob grants them from his own account, to these two devices only, so
     only his laptop can sign in for him.
3. P publishes a **device message** (DP3) `{ act: "portal:login:request", res: "device:<L>",
   to: "role:portal-monitors" }`, signed by its own key, with its credential, through SubEtha. W
   checks the message itself (credential, revocation, grant, addressee, replay) and records a
   pending login for L. SubEtha only carries it (DP6). P could instead hand it to the laptop by QR
   code, Bluetooth or the local network (DP7).
4. L opens the portal. **Peer authentication** (DP2): L proves it is L and holds `portal:sign-in`;
   W proves it is the member of `portal-monitors`, so L knows it reached the real portal. W matches
   the pending request and starts a session for the user L (DP4), bound to L's credential, which
   ends when the credential is revoked or L gives it up.

## 5. Deliverables

Each item is one task, in this order; every one ships with spec text, conformance vectors (JS,
Python and Go verifiers), CLI and SDK support, a CI-run sample and docs, as the conventions require.

### DP1. Who may grant a site's actions, and device identity without ownership

Done. As built: links are made with `prior_credential` and `link_home: true` and always name the
account that issued the presented credential; linking is charged `home_link` (proposed, at its
floor) on top of the issue; a home rule is one per audience with optional actions; invitations are
signed and stored nowhere. `link_home` in the CLI and browser
SDK followed (`^dp-link-clients`). Left for later parts: the samples (DP8).

**Site setting.** An audience gets `grantable_by`:

- `"any"` (default; today's behaviour): any account may grant its own devices the audience's
  actions.
- `"owner"`, or a list of accounts: only those accounts may. `validateIssue` refuses the actions to
  credentials of any other account. The setting is in the audience's public record, so
  `createVerifier({ catalog: true })` also refuses credentials of unlisted accounts issued before the
  setting changed.

Both are first-class: a site picks per audience (per action if a real site needs it; start per
audience). Neither stops narrowing by the device's side (below).

**Device identity without ownership.** Every device gets a **device key id**, `dk_` + the RFC 7638
thumbprint of the first key it enrolled with. Rotation proves both keys (spec/credential.md, renewal
and rotation), so the id survives it, and every credential the device holds, from any account,
carries the same `dk` claim. `device:<dk>` names a device in `resources`, `to` and `aud`. Nothing
else is required: a device with no owner, home account or link is fully usable, and sites must not
need one. Old verifiers ignore the new claim.

**Optional link to an owner.** A device that has a credential from some account (its "home") may
present it, signed by the same key, when it enrolls elsewhere; the new credential then carries
`home: { acct, name }` checked by DBA. With a link:

- approvers and sites see whose device it is;
- the home account lists what its devices hold from other accounts and can make a device give any
  of it up (self-revocation exists; this adds the owner's dashboard and API);
- the home account may set, per audience and action, which of its devices may accept grants from
  others; DBA then refuses issuance outside that and revokes credentials that fall outside a
  tightened rule. This is how Bob says "only this laptop logs in" when Alice does the granting.

A device without a link is outside any home account's rules, by design: an owner limits only
devices they have claimed.

**Invitations.** A site owner can send a link that pins their account and the grants on offer (like
the `requested_account` pin brokers use), so a stranger's approval cannot be substituted.

Rent and prices: the issuing account pays, as today. Private audiences without a DNS name are not
needed (§7 Q2).

### DP2. Peer authentication (mutual, any transport)

Done (`^dp-peer`). As built: [spec/peers.md](../spec/peers.md) is the format. `to` is always the other device's
key id, and what the other must be (device, role or allowed action) is each side's own expectation; the hello
is unsigned JSON that names its sender; the vectors are `spec/vectors/peers.json`.

- A three-message handshake of compact JWS, `typ: dba-peer+jwt`, each signed by a device key and
  sent with that device's credential: A sends a random challenge; B answers with its credential and
  a peer proof over `{ chal_a, chal_b, aud, iat }`; A answers with its own over `chal_b`. `aud` is
  the other side's audience, device (`device:<dk>`, DP1) or role (`role:<id>`).
- Each side verifies the other's credential (signature, status list, `aud`), key match, both
  challenges and freshness, then evaluates the other's grants for the action it claims. Optional
  channel binding (a TLS exporter or an ECDH public key) so the result covers the channel.
- Over HTTP it reuses DPoP for the client half; the server half is two response headers
  (`DBA-Server-Credential`, `DBA-Server-Proof` signed over the client's DPoP `jti`), so existing
  sites can add server proof without changing requests.
- `packages/verify`: `createPeer({ credential, key, audience })` with `hello`, `answer`, `finish`;
  ports and vectors (`spec/vectors/peer.json`); `dba peer connect|listen` in the CLI.

### DP3. Device messages (authorization that travels through relays and queues)

Done (`^dp-messages`). As built: [spec/messages.md](../spec/messages.md) is the format, `names` lists in full
who a receiver is, and `POST /api/v1/authorize` takes a `message` in place of a proof and request.

- `typ: dba-message+jwt`, signed by the sending device's key, header carries `cid` and `jwk` (as
  statements do). Claims: `act`, `res?`, `to` (audience, `device:<dk>` or `role:<id>`), `iat`,
  `exp` (at most 10 minutes later), `jti`, and `body` or `body_sha256`.
- The receiver verifies the credential, that `to` names itself, evaluates the sender's grants for
  `act`/`res` (offline; online-only grants via `/authorize`), and keeps `jti` until `exp`
  (`ReplayCacheDO` or the in-memory cache).
- SubEtha carries it unchanged (a sibling-repo change, §7 Q6); it may also accept it as the publish
  authorization so one signature serves both.
- Statements stay for payloads a relying party defines; messages are DBA's own authorization
  envelope.

### DP4. Device sign-in: every device is its own user (§7 Q4)

Done (`^dp-sign-in`). As built: [spec/device-sign-in.md](../spec/device-sign-in.md). The audience field is
`sign_in_subject`; the id's HMAC key is random per site and kept in the registry, so no other key's rotation
changes users; its price is `login_device` (the existing price is below its cost), approved by the owner 2026-12-20.

- A reserved action per audience, `<namespace>:sign-in`, that catalogs may list. Only a device whose
  grants allow it (with all their constraints and gates) can sign in; holding any other action, such
  as `portal:login:request`, is not enough.
- An OIDC client setting `subject: "device"`: sign-in then needs a device credential (no browser
  session), and the ID token's `sub` is the device: a pairwise id, HMAC of the client and the
  device key id (DP1), so it is stable across renewal, rotation and the accounts that issued the
  device's credentials, and differs per site. `acct` (the issuing account) and, when linked, `home`
  are extra claims; sites must not use them as the subject.
- Today's clients keep `sub` = account until they opt in. The docs recommend opting in; a later
  task may make it the default for new clients.
- `site` helpers in `packages/verify` for device-bound sessions (Stage B) start a session only for a
  credential holding `sign-in`, key the session by device key id, and end it on revocation.

### DP5. Roles: named sets of devices, and exclusivity

Done (`^dp-roles`). As built: [spec/roles.md](../spec/roles.md) is the format; `role:<id>` works in a
message's `to`, a grant's `resources` and (DP2) a peer's name, not in `aud`; a device asks the owner to add a
member with a change request (`role_member_add`); the dashboard page is Roles.

- An account defines roles (`role_…`): a name, members (devices by device key id, DP1) and
  `max_members` (1 = exclusive). Changes are prepaid operations and audited.
- Roles are published as signed lists beside the status lists (as address lists are,
  spec/lists.md), so verifiers resolve `role:<id>` in `aud`, `to` and `resources` offline, cached.
- Adding a member to a full role is refused (`role_full`, 409) until the owner removes one (§7 Q3).
  A role may hold no members at all.
- An "who can do what" view: per action and role, the devices that hold it, on the dashboard and
  `GET /api/v1/authorizations`.

### DP6. SubEtha carries and accepts device messages (sibling repo, owner's answer to Q6)

- subetha.us delivers a `dba-message+jwt` unchanged and shows subscribers which device sent it.
- A publish whose body is a device message may use that message as its authorization (the
  sender's `subetha:publish` grant checked from the message's credential), so one signature
  serves both.
- Work happens in the subetha.us repository; this repo adds the conformance vectors it runs and a
  request note in `integrations/`.

Done (`^dp-subetha`) here: a message may name, in a signed `via` claim, the one address where a carrier may
publish it on the sender's account ([spec/messages.md](../spec/messages.md), Carriers). Without it, anyone
who was sent a message could publish it elsewhere at the sender's cost. The subetha.us side is in that
repository (spec §8.3, `workers/api/src/device-message.ts`).

### DP7. Local channels between nearby devices (owner's answer to Q5)

- Carry DP2 handshakes and DP3 messages over a QR code (shown on one device, scanned by the other),
  Bluetooth LE, and the local network (discovery by mDNS, then HTTP), with no DBA server in the path
  once credentials and status lists are cached.
- QR codes hold about 2.9 KB, so a credential may be sent by reference: its `cid` plus a hash, fetched
  from a new public, free, cached `GET /api/v1/credentials/{cid}/public` (credentials are not
  secret, spec/credential.md §1), or from the receiver's cache.
- Samples: a phone app sample (docs/samples/android, ios) and the CLI (`dba peer --qr`, `--ble`,
  `--lan`).

Done (`^dp-local`): [spec/local-channels.md](../spec/local-channels.md), `packages/verify/src/local.js`, `dba peer`
and `dba message send`. Two changes from the plan. **No public credential endpoint:** a large value is
split over several QR codes instead, which works with no network, and the server neither stores signed
credentials nor shows a device's grants to whoever knows its `cid`. **Bluetooth in the CLI needs an
optional native package;** it is tested against a simulated radio only (`^dp-ble-radio`).

### DP8. The driving example, end to end

- `docs/samples/device-to-device/`: two accounts (Alice, Bob), three CLI devices (phone, portal,
  laptop) and a local SubEtha, run in CI.
- A second sample with no ownership at all: a display enrolled from an invitation, granted
  `menu:show` by the restaurant's account, with no home link.
- A docs page "Devices that trust each other", linked from the docs index, and rewritten intro
  text in master_plan §1–2 so device-to-device is a first-class use, not an aside.
- Service conformance cases (packages/service-conformance) for DP1, DP4 and DP5.

Done (`^dp-example`): `docs/samples/device-to-device/` (`portal-example.mjs`, `menu-example.mjs`), the guide's
example section, master_plan §1–2, and the `rest.principals.*` conformance cases. CI runs the portal
example with a stand-in relay, and through the real SubEtha in `npm run test:joined`.

Order: DP1, DP3, DP2, DP5, DP4, DP6, DP7, DP8. DP1 first because the example needs two owners; DP3
before DP2 because the message format is the smaller half and DP2 reuses its checks.

## 6. Money

Offline checks (peer proofs, messages, role lists from cache) are free. New paid operations:
issuing to another person's device (the existing issue price, paid by the issuer), role create/change (like a named-list change), role
list publishing (like status lists), and device sign-in (existing sign-in price). Each gets its counts
in `OPERATIONS` and `src/cost-counts.test.js` and must pass the price-floor test.

## 7. Questions for the owner

All answered 2026-12-20:

1. One owner or several? **Several**: a portal owned by one person must admit another person's
   devices. Both ways of granting stay supported, and the device's side can always narrow (DP1).
2. Does the hidden portal have a DNS name it can prove? **Yes**: it registers as an ordinary
   audience; private audiences are dropped.
3. When a role is full? **Refuse** (DP5).
4. Who does the sign-in name? **The device**: every device is its own user at the site (DP4). In
   the example the phone cannot sign in at all; it may only ask that the laptop be let in.
5. Local channels (QR, Bluetooth, local network)? **Yes** (DP7).
6. May the plan change subetha.us? **Yes** (DP6).

Also from the owner: authorization never requires ownership (§1, DP1).

## 8. Not in scope

Server-held device keys (D1 stays), delegation chains deeper than one level, and any weakening of
"deny by default".
