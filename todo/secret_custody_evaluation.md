# Secrets guarded by several independent approvals: where it belongs, and its requirements

**Evaluation. Nothing is decided or built.** This file compares three places to build the app: inside
DBA, as a separate app on DBA, or entirely separately. It lists the requirements without
choosing how to meet them and records the questions the owner still has to answer (§6). Once
the owner answers them, turn this file into a plan or move it to `done/`.

## 1. The idea in one paragraph

The app holds a **secret** and a separate **procedure** for using it. The procedure demands
several independent authentications, so an attacker who gets past one of them still cannot use
the secret. For example, the secret may be used only if I approve, my wife approves, my brother
approves, it is 9:00–17:00 Central time, and we are at my parents' house. Each approver can add
gates to their own approval and, under limits, remove them. A person can move their approval to
a new device when an old one dies. Alternatively, an approval can be tied to one device for good,
so that losing the device loses the secret.

## 2. Recommendation

**Build it as a separate app on DBA, not inside DBA and not on its own.** The separate app is
called "the vault" below, as a working name. DBA should also gain a few general features that this
app needs (§5), most of which P2PMFA already asked for in B19.

### 2.1 Why not inside DBA

1. **Independence is the point of the app, and holding the secret in DBA would remove it.** If the
   same service checks every approval *and* holds the secret, one compromise defeats all the
   approvals. That compromise could be the DBA Worker, its `GATE_SEALING_KEYS`, an insider, the
   hosting account, or a bug in the gate engine. Keep custody of the secret in a separate component,
   so DBA's "allow" is **necessary but not sufficient**. Better still, store the secret so that DBA
   holds at most one piece of it (§4, option C).
2. **DBA's promise is "we hold nothing worth stealing".** Principle 1 and D1 say that device private
   keys never reach DBA, and credentials are readable rather than secret. Today a DBA breach lets an
   attacker grant access, and that access can be revoked. If DBA held the secrets, a breach would
   *disclose* them, and disclosure cannot be revoked. That is a different level of liability, with
   different Terms (L11) and a different security review (L12). The frame spec already refuses to
   store secrets through DBA (spec/frame.md).
3. **Most of the work is not authorization.** The vault would own how a secret is sealed or split,
   whether it is revealed or used where it is kept, destruction, succession, recovery, and
   rotation after a reveal. None of that belongs in an authorization service.
4. **The siblings already work this way.** P2PMFA uses DBA through its public APIs and puts its
   enhancements in DBA as general features (B19). The vault can do the same, and anyone can
   then run it against their own DBA accounts.

### 2.2 Why not entirely separate

DBA already has most of the machinery that makes a procedure trustworthy, and that machinery is
security-critical. Rebuilding it would cost months and duplicate code that has been reviewed:

| Needed by the vault | Already in DBA |
|---------------------|----------------|
| Approvals bound to a person's own devices, with keys that never leave them | Device credentials, DPoP, attestation (TPM, Secure Enclave, Android), revocation |
| Factors chosen by each approver | Gates: `owner`, `dba-device`, `totp`, `webauthn`, `webhook`, `duo`, `okta-verify`; sign-in gates per audience |
| m-of-n approval by other people, with a veto | `group` gate (vendor groups); `circle` gate planned (B19 C1) |
| Time windows in a named zone | `when.windows` with an IANA `tz` (evaluation.md §3.3) |
| Place | `where` (network or device location; weak), `net` latency bound and address lists (stronger, §3.10) |
| Fail closed, with an optional veto window | `on_timeout: deny / allow`, audience policy `fail_open: false` |
| A floor that users cannot lower | Audience catalog `gates.require` and `kinds`; owners may add gates but never remove the audience's |
| Changes that weaken protection need approval | Loosening sign-in gates opens a `settings` gate request; generalised in B19 C3 |
| Minimum waits | Planned (B19 C2) |
| Push-fatigue controls, number matching, audit, notices | Built |
| Prepaid metering where a refusal never counts as consent | Built (ledger, price floor, cost brake) |

### 2.3 How the work would be split

- **DBA answers "is this the person, on the device they named, with the factors they chose?"**
  Each approver has their own DBA account. They approve with a DBA credential for a vault action
  such as `vault:approve`. Their own gates on that credential, or their sign-in gates for the
  vault, are the "gates on their own approval". The vault's catalog policy sets a floor (for
  example `fail_open: false`, hardware factors only) that no approver can go below.
- **The vault answers "which people, when, where, which secret, and what happens with it".** It
  owns the secret, its procedures, the requests to use it, the version history of every
  procedure, recovery and succession. It checks time and place with `@devicebasedauth/verify`, so
  the evaluator still has one implementation.
- **Approvals arrive as evidence the vault can check itself.** Each one is a DPoP-signed statement
  from the approver's device over the specific request. The vault verifies it offline against the
  readable credential. The alternative is a single "allow" from DBA that the vault has to trust.
  Credentials are readable, so the vault can see when an approver re-issues a credential with
  fewer gates. It can then apply its own delay and notice before accepting the weaker credential
  (R7.3). That covers a weakening DBA would otherwise allow immediately.

The vault could instead put the whole procedure into one DBA grant (`require.gates` plus `when`
and `where`) and trust DBA's decision. That reuses more of DBA, but DBA then becomes the single
point the procedure rests on (T12), and it needs gaps G2–G5 filled first. This is decision Q11.

## 3. Requirements

These are written to be independent of how they are met. Each is tagged **[stated]** (in the
request) or **[inferred]** (implied by the goal or by similar systems). The owner should confirm
or strike each inferred one. ⚠ marks a requirement in tension with another, and §3.11 lists the
tensions. Inconsistent requirements are kept on purpose.

### 3.1 Secrets

- **R1.1** [stated] The app manages secrets whose use the custodians want to control.
- **R1.2** [inferred] A secret may be a short value (password, PIN, seed phrase, recovery codes), a
  key that does its work without being shown (signing, decryption), or a document.
- **R1.3** [inferred] A secret can be *revealed* (delivered to a person or program) or *used in
  place* (an operation is performed with it and nobody learns it). ⚠ T7
- **R1.4** [inferred] Nobody can read a stored secret without completing its procedure: not one
  custodian, not the operator, not the hosting provider, not DBA. ⚠ T2, T13
- **R1.5** [inferred] A secret has named custodians, and one person may be a custodian of many
  secrets.
- **R1.6** [inferred] The secret's value can be replaced (rotation) and its procedures kept.
- **R1.7** [inferred] A secret can be destroyed so that no procedure can ever use it again, and the
  custodians can see that it was destroyed.
- **R1.8** [inferred] Custodians can see that a secret exists, along with its name, description and
  procedures, without seeing its value.
- **R1.9** [inferred] Whether a secret exists, and who its custodians are, can be hidden from
  everyone else.

### 3.2 Procedures

- **R2.1** [stated] A secret and the procedures for using it are separate. A procedure can change
  without changing or re-entering the secret. ⚠ T2
- **R2.2** [stated] A procedure combines several requirements that all have to hold (AND).
- **R2.3** [inferred] A procedure can also use thresholds ("any 2 of my 3 siblings") and
  alternatives ("my YubiKey or my phone").
- **R2.4** [inferred] A secret may have more than one procedure, for example an everyday one and a
  slower break-glass one. ⚠ T1 (each added procedure is another way in)
- **R2.5** [stated] Requirement kinds include a person's approval, a time window and a place.
- **R2.6** [inferred] Further requirement kinds:
  - a particular device;
  - a minimum wait or notice period during which any custodian can veto;
  - a validity period (not before, not after);
  - a count or rate limit (at most once a month);
  - a liveness condition (only if the owner has not checked in for 30 days, a dead man's switch);
  - a stated purpose recorded with the request.
- **R2.7** [inferred] Every custodian can read a procedure in plain language and see exactly what it
  takes to use the secret.
- **R2.8** [inferred] Given the same evidence, a procedure always gives the same result. A refusal
  names which requirement failed.
- **R2.9** [inferred] Each use is a separate request with its own purpose. Evidence gathered for one
  request cannot be replayed for another, or used after the request ends.
- **R2.10** [inferred] Procedures fail closed. A requirement that cannot be checked denies.
- **R2.11** [inferred] A requirement may optionally pass when nobody objects within a set time (a
  veto window), shown as such. ⚠ T5
- **R2.12** [inferred] A request can be checked against a procedure without using the secret, as a
  rehearsal or drill.

### 3.3 Approvals by people

- **R3.1** [stated] A named person's approval can be required for each use.
- **R3.2** [inferred] Approvers prove who they are independently. One person's approval cannot come
  from another person's device or account, or from the requester's device.
- **R3.3** [inferred] One person counts once. No one can satisfy two approval requirements, even
  through two accounts.
- **R3.4** [inferred] Whether "I approve" counts when I am also the one requesting is set per
  procedure. If it counts, it needs a different factor from the one that made the request.
- **R3.5** [inferred] An approver sees who asks, for which secret, for what purpose, from where and
  when, and which approvals are already in.
- **R3.6** [inferred] Any approver can deny. Whether one denial vetoes the whole request is set per
  procedure.
- **R3.7** [inferred] An approval expires after a set time and can be withdrawn until the secret is
  used.
- **R3.8** [stated] An approver can add gates to their own approval, for example "my approval needs
  my security key and my phone".
- **R3.9** [stated] An approver can remove gates they added. ⚠ T3, T4
- **R3.10** [inferred] Approvers are protected from prompt fatigue: rate limits, number matching,
  and no bare "Approve?" prompt.
- **R3.11** [inferred] An approver can hand their role to someone else for a while (a vacation).
  ⚠ T15
- **R3.12** [inferred] An approver who has been coerced can signal it (a duress answer). ⚠ T8

### 3.4 Time

- **R4.1** [stated] Time windows are set in a named time zone (America/Chicago) and follow daylight
  saving time.
- **R4.2** [inferred] The time comes from a source that neither the requester nor an approver can
  set. ⚠ T6
- **R4.3** [inferred] The procedure says what has to fall inside the window: the request, every
  approval, the use, or all three.
- **R4.4** [inferred] Calendar exceptions are supported, such as dates or holidays.

### 3.5 Place

- **R5.1** [stated] A place can be required ("we are at my parents' house").
- **R5.2** [inferred] The procedure says *who* has to be at the place: the requester, each approver,
  or everyone at the same time (co-presence). ⚠ T11
- **R5.3** [inferred] Each place requirement states how strong its evidence is, and custodians can
  see that strength. It ranges from a self-reported phone location (weak) to a network address, an
  object that stays at the place, or a measured round trip to something at the place (stronger).
  ⚠ T6
- **R5.4** [inferred] A place's definition is private to the custodians.
- **R5.5** [inferred] A place can be redefined (the parents move), under the rules for changes
  (§3.7).

### 3.6 Devices

- **R6.1** [stated] An approval or factor can be bound to a particular device.
- **R6.2** [stated] A binding can be *transferable*: its owner can move it to a new device, so a
  device that stops working does not lose access.
- **R6.3** [stated] A binding can be *non-transferable*: if that device is permanently unavailable,
  so is that path to the secret. Nobody can restore it, including the operator. ⚠ T1, T13
- **R6.4** [inferred] Whether a binding is transferable is chosen when it is created and every
  custodian can see it. Making a non-transferable binding transferable counts as weakening.
- **R6.5** [inferred] Transferring a binding requires proof that the person is who they claim to be,
  without the old device. It is announced to every custodian and takes effect after a delay. ⚠ T13
- **R6.6** [inferred] Device keys cannot be extracted, and hardware-backed keys (attestation) can be
  required.
- **R6.7** [inferred] A device's owner can disable a lost or stolen device at once. That only
  strengthens the procedure, so it needs no delay.
- **R6.8** [inferred] Before a custodian creates a non-transferable path, the app warns them that the
  secret can be lost and asks for explicit consent.

### 3.7 Changing procedures

- **R7.1** [stated] Procedures can change, but only in limited ways.
- **R7.2** [inferred] Strengthening takes effect at once. Examples: adding a requirement, narrowing a
  window, raising a threshold, adding an approver. ⚠ T4
- **R7.3** [inferred] Weakening is held as a pending change. It must be approved under the procedure
  as it stands, announced to every custodian, and wait out a delay during which any custodian can
  veto it. Examples: removing a requirement, widening a window, lowering a threshold, removing an
  approver, making a binding transferable, adding a procedure. ⚠ T10
- **R7.4** [inferred] Every change is versioned. A request is evaluated against the version current
  when it was made, and pending changes are visible.
- **R7.5** [inferred] Some properties can be fixed for a secret's whole life, such as "never fewer
  than 3 approvers" or "this device binding is permanent". Nobody can change them. ⚠ T9
- **R7.6** [inferred] The app classifies every kind of change as strengthening, weakening or neutral,
  and the classification is published.
- **R7.7** [inferred] An approver can be removed or replaced after a death, an incapacity or a
  falling-out. ⚠ T9, T10
- **R7.8** [inferred] Concurrent changes cannot combine into something nobody approved.
- **R7.9** [inferred] Strengthening that would make the secret impossible to use is refused, or needs
  the same consent as weakening. ⚠ T4

### 3.8 Independence and attack resistance

- **R8.1** [stated] An attacker finds it hard to use a secret in a way the custodians did not
  support.
- **R8.2** [inferred] No single compromise is enough to use the secret. That covers the operator,
  the hosting provider, DBA, one approver's device or account, the requester's device, the
  notification channel and the time source. ⚠ T6, T12
- **R8.3** [inferred] The app shows custodians where requirements share a dependency, for example two
  approvals from the same phone, recovery through the same email account, or approvers on one
  family plan. ⚠ T11
- **R8.4** [inferred] Nobody, including the operator, can forge approvals, change procedures or edit
  the audit trail without being detected.
- **R8.5** [inferred] Approvers resist social engineering. Requests show their context, and unusual
  ones (a new device, an odd hour, a first use) are flagged.
- **R8.6** [inferred] An outsider cannot destroy access, for example by flooding the app with
  requests or triggering lockouts. The custodians' own choices are the only exception (R6.3).
- **R8.7** [inferred] The protocol is openly specified and independently implementable, with test
  vectors, as the siblings do.

### 3.9 Availability, loss and succession

- **R9.1** [inferred] Custodians who satisfy a procedure can use the secret within a stated time
  (minutes), apart from any minimum wait they chose.
- **R9.2** [inferred] The secret stays usable if the operator shuts down or DBA is unreachable.
  ⚠ T6, T12
- **R9.3** [stated] Losing a device with a transferable binding does not lose access (R6.2).
- **R9.4** [stated] Losing a device with a non-transferable binding loses that path for good (R6.3).
- **R9.5** [inferred] What happens when an approver dies or can no longer act is set in advance: a
  substitute after a wait, or permanent loss.
- **R9.6** [inferred] A secret can pass to named successors under conditions set in advance
  (inheritance).
- **R9.7** [inferred] Backups and escrow copies are themselves governed by procedures. They are
  never an unguarded way around one. ⚠ T1
- **R9.8** [inferred] Custodians can check periodically that every path still works (all devices
  alive, all approvers reachable). They find a dead path before they need it.

### 3.10 Visibility, notice, privacy, cost

- **R10.1** [inferred] Every custodian can see every request, approval, denial, use and change, or as
  configured. ⚠ T8
- **R10.2** [inferred] Each approver chooses how they are notified. A failed notice is shown and never
  counts as consent or as silence.
- **R10.3** [inferred] Seeing activity and approving are separate permissions. Stopping what someone
  can see takes effect at once.
- **R10.4** [inferred] Each person learns only what their role needs. An approver need not learn the
  value, the other approvers' places, or other secrets.
- **R10.5** [inferred] Records are kept for a bounded time.
- **R10.6** [inferred] Approvers who are not technical (elderly parents) can approve from a phone in
  under a minute, and every procedure has a plain-language summary.
- **R10.7** [inferred] Costs are paid in advance. A refusal for lack of balance never lets a request
  through, and never destroys a secret by itself. ⚠ T14
- **R10.8** [inferred] The operator cannot hand over a secret under legal compulsion, because they
  cannot read it (follows from R1.4).

### 3.11 Inconsistencies and tensions

| ID | Requirements | The conflict |
|----|--------------|--------------|
| T1 | R6.3, R9.4 vs. R2.4, R6.2, R9.5, R9.7 | A device-bound path is only final if there is no other way in. Any second procedure, backup, transfer or succession rule for the same secret goes around the binding. "Lose the device, lose the secret" holds only when that path is the *only* path. |
| T2 | R2.1 vs. R1.4, R8.2 | If a service enforces the procedure, the procedure can change freely, but that service is a point of trust. If cryptography enforces it (the secret split among the custodians), changing the procedure means re-splitting the secret, which needs the custodians' cooperation, so it is no longer separate from the secret. |
| T3 | R3.8, R3.9 vs. R7.3, R8.3 | If my wife's approval requires her security key, the rest of us rely on that. Her right to drop the requirement conflicts with the others' assurance. Either her removal is a weakening of everyone's secret, so it is delayed and can be vetoed, or her gates are her business alone. |
| T4 | R7.2 vs. R8.6, R9.1, R7.9 | If strengthening is instant and anyone may do it, one custodian (or an attacker who has their account) can lock everyone out. They can add an impossible requirement, an empty time window or a dead device. |
| T5 | R2.2, R2.10 vs. R9.1 | Each required, fail-closed approval is also a single point of failure for availability. "All of me, wife, brother, a time window, a place" is usable only when everything lines up at once. A veto window (R2.11) restores availability by letting silence count, which an attacker can arrange. |
| T6 | R4.2, R5.3 vs. R8.2, R9.2 | Cryptography cannot prove time or place. Something trusted must vouch for them, such as a server clock, a device kept at the house or a measured round trip. That witness is a party that can be compromised and must stay alive. |
| T7 | R1.3 (reveal) vs. R2.1, R7.x, R8.1 | Once a value is revealed, procedures, revocation and changes no longer bind whoever saw it. Revealing is safe only for one-time secrets, or when the value is rotated after every reveal. |
| T8 | R10.1 vs. R10.4, R3.12 | A duress signal that everyone can see warns the coercer. An audit that shows everyone everything shows each approver's place and habits. |
| T9 | R7.5 vs. R7.7, R9.5 | "This can never change" and "replace an approver after death or divorce" cannot both hold for the same property. |
| T10 | R7.3 vs. R7.7 | If removing an approver must be approved under the current procedure, the approver being removed (for example an ex-spouse) can veto their own removal forever. |
| T11 | R5.2 (co-presence) vs. R8.2, R8.3 | "We are all at my parents' house" puts every approver in one room, where a single coercer can reach them all. Co-presence makes the approvals less independent. Shared family phones, Wi-Fi and accounts do the same. |
| T12 | §2.3 (reuse DBA) vs. R8.2, R9.2 | Building on DBA reuses reviewed machinery, but DBA then becomes something the vault depends on, both for security (DBA could forge approvals unless the vault checks device signatures) and for availability (if DBA is down, no approvals can happen). |
| T13 | R1.4, R6.3 vs. R6.5, R9.5 | Any recovery the operator can assist with lets the operator past the procedure. "Nobody can restore it" and "we can help you recover" cannot both hold. |
| T14 | R10.7 vs. R9.1 | If the payer stops funding the account, notices and approvals stop, so the secret becomes unusable. If use is free, the operator carries unbounded cost. |
| T15 | R3.11 vs. R3.2, R3.3 | Handing your role to someone else can put two roles in one person's hands, or let an attacker take one over. |

## 4. Ways to hold the secret (for comparison, not chosen)

| Option | How | Fits | Breaks |
|--------|-----|------|--------|
| A. Custodial | The vault stores the secret encrypted under a key it holds, and uses or releases the secret when the procedure passes. | R2.1 and R7.x easily; transfers and recovery are simple | R1.4 and R8.2: the vault operator is one point of trust (T2, T13) |
| B. Split among custodians | The secret is split (k-of-n secret sharing or threshold keys), and each approver's device holds a share that it releases only after its own owner's gates pass. | R1.4, R6.3 (losing a share-holding device really loses it), R8.2 | R2.1 and R7.x (re-splitting on change, T2); time and place need a witness that holds a share (T6) |
| C. Split, with witnesses | As B, plus shares held by witnesses: a time service that releases its share only during the window, a device that lives at the parents' house. DBA or the vault may hold one share and never more than one. | Most of R8.2; time and place become real requirements | Complexity; every witness must stay alive (T5, T6); changes still need re-splitting |
| D. Hardware-held | The secret lives in a hardware module (an HSM, a smart card, a phone's secure element), and the module acts only on approvals it can verify itself. | Use without reveal (R1.3); R1.4 against the operator | Portability, recovery, and trust in the hardware vendor |

None of these needs DBA to hold a secret. The key point for the DBA question is that, in options
B and C, DBA authenticates the people and DBA's own compromise yields at most one share.

## 5. What DBA would need (gaps), whichever option is chosen

| Gap | Need | Existing work |
|-----|------|---------------|
| G1 | Approvers are named people on their own DBA accounts, with no vendor group | B19 C1 (`circle` gate) |
| G2 | An approver's answer goes through that approver's own gates | group_gate.md §10 Q5 `approver_gated` (not built) |
| G3 | k-of-n across gate entries; more than 3 entries | additional_gates.md §12 (open) |
| G4 | Time and place conditions on each *approval*, not only on the requester's grant | additional_gates.md §12 (open) |
| G5 | Minimum waits; weakening that is delayed and announced for gates, circles and device bindings | B19 C2, C3 |
| G6 | Approval receipts the vault can check on its own: the approver's device signs the specific request (dba-device answers already do; owner, TOTP and circle answers are only DBA's record) | New |
| G7 | A gate bound to one device for good: DBA refuses to point it at another device, and re-pointing a transferable one is delayed | New (gates name a device id; re-pointing is currently a gate edit) |
| G8 | Co-presence or place anchored by a fixed device: an anchor device at the place, plus a proof that an approver's device was near it (round trip, or a code shown by the anchor) | Partly: `net` latency (B10), `dba-device` gate; co-presence is new |

G1, G2 and G5 are general features that P2PMFA also needs. G3 and G4 are open questions in the
gates design already. G6–G8 are new, and each would be its own plan in DBA.

## 6. Questions for the owner

Each of these changes the recommendation or the requirements:

| # | Question | What it decides |
|---|----------|-----------------|
| Q1 | What kinds of secrets, and is each one revealed to a person or used where it is kept (signing, decrypting)? | Options A–D; T7 |
| Q2 | Who is the attacker? An outsider with a stolen phone, one custodian acting alone, a coercer, the operator, DBA itself? Must the scheme hold if DBA is compromised? | Whether option A is enough; T12 |
| Q3 | When the procedure passes, who receives or uses the secret: the requester, all custodians, a program? Is "I" both a requester and an approver? | R3.4 |
| Q4 | "We are at my parents' house": the requester, every approver, or everyone together? Is phone location good enough, or must something kept at the house vouch for it? | R5.2, R5.3; T6, T11 |
| Q5 | Must the 9–5 window cover the request, each approval, the use, or all of them? | R4.3 |
| Q6 | When a device-bound path is lost, may the secret really become unusable, or must some slower path always remain? | T1 |
| Q7 | Who may change a procedure? For a weakening change, whose consent is needed and how long is the wait? Do an approver's own gates belong to them alone, or to every custodian? | R7.x; T3, T4, T10 |
| Q8 | What should happen on an approver's death, incapacity or divorce? | R7.7, R9.5; T9 |
| Q9 | Must secrets stay usable if the hosted service or DBA disappears? | R9.2; T6, T12 |
| Q10 | Is this for your family first, or a product for anyone? Is it part of P2PMFA (S4 "circle approvals and waits") or its own app? | Where the vault's code lives |
| Q11 | Should the vault evaluate the procedure itself, using DBA only to authenticate each person (recommended), or trust a single DBA decision? | §2.3; T12 |
