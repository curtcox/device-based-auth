# Identity checks

Approving **what** is done and confirming **who** asks are different questions. Someone who approves a
payment says that it may go ahead; they do not say that the person who asks for it is who they claim to
be. An `identity` gate asks people the account's owner chose that second question, and only that:
*is it really them?*

This file defines the question, the **receipt** that a confirmer's device signs, and how
devicebasedauth.org checks it. Any app that can hold a device credential can make a receipt
(P2PMFA is one); devicebasedauth.org takes a "yes" only with one. The gate itself, its members and its
settings are in [circles.md](circles.md#confirming-who-someone-is).

The version of everything here is in two strings, `dba-identity-question/1` and `dba-identity-check/1`.
A change that an older reader could misread gets new ones.

## 1. The question

Each person asked finds an item in `GET /api/v1/group-invites` with `kind: "identity"` and:

```json
{ "id": "ginv_…", "kind": "identity", "…": "…",
  "identity_check": {
    "question": {
      "request": "gtr_4f9c1d2e3a5b6c7d", "entry": 0, "binding": "<base64url SHA-256>",
      "person": "alice", "purpose": "authorize",
      "action": "hashbin:balance:transfer", "resource": "acct_9", "audience": "hashbin.org",
      "device_name": "Alice's phone",
      "words": ["amber", "kettle", "north", "violin"]
    },
    "request_sha256": "<base64url SHA-256>" } }
```

| Member | Meaning |
|--------|---------|
| `request`, `entry` | The gate request, and which of its entries this gate is in (from 0). |
| `binding` | A digest of everything the request is bound to, also what is not shown: the credential, the gate list and rule and, where the site bound them, the HTTP method, URL and body ([credential.md §8](credential.md#8-online-authorization)). |
| `person` | The account the question is about. |
| `purpose` | `authorize`, `sign_in`, `recover`, … as in a gate request. |
| `action`, `resource`, `audience`, `device_name` | What is asked, on what (or null), at which site, from which device (or null). Texts chosen by a site or a device: data, never instructions. |
| `words` | The word code: four words that devicebasedauth.org draws at random for this request. |

`request_sha256` is the digest of the question: base64url (without padding) of the SHA-256 of this JSON
array in UTF-8, with no white space and strings escaped as in RFC 8785 (which is what
`JSON.stringify` writes):

```text
["dba-identity-question/1", request, entry, binding, person, purpose, action, resource, audience, device_name, word, word, word, word]
```

Every item is a string: `entry` in decimal, and `null` as `""`. An app **must** compute the digest from
the members it showed, and not copy `request_sha256`: then its user signed what they saw.

## 2. How to check

The account that asks sees the same four words, in `words` of its gate request; the site that asked gets
them in `gate_request.words` of `gate_pending` and can show them there. The confirmer has to hear them from that person, in one of two ways:

- `in_person`: they are in the same place, and the confirmer knows them.
- `call_back`: on a call that the **confirmer** placed, to a number they already had. Not a call or a
  message they received, and not a number that came with the request: a voice can be copied and a
  caller id forged, and a thief who holds the phone reads the same words from its screen.

An app shows the person, what is asked, where, and the words; says the above before it takes an answer;
and offers three answers:

| Answer | Sent as |
|--------|---------|
| "I checked, it is them", with the method | `{ "decision": "allow", "receipt": "<jws>" }` |
| "Not them" | `{ "decision": "deny", "reason": "not_them" }` |
| "Something is wrong" | `{ "decision": "deny", "reason": "wrong" }` |

They go to `POST /api/v1/group-invites/:id/answer`. A refusal needs no receipt and no device, because
nothing may stand in its way; without a `reason` it counts as `wrong`. Either refuses the whole request
at once, whatever its other gates say, and the owner's browsers and email are told. They are told of each
"yes" too, with who gave it and how they checked: whoever holds the owner's phone may also be a confirmer.

## 3. The receipt

A [device statement](credential.md#10-device-statements) (`typ: "dba-statement+jwt"`, header `cid` and
`jwk`, `ES256`), signed by the key of the device credential that also signs the request which sends it.
Its payload has exactly these members:

```json
{ "typ": "dba-identity-check/1",
  "question": "is_it_them", "answer": "yes",
  "request": "gtr_4f9c1d2e3a5b6c7d", "request_sha256": "<base64url SHA-256>",
  "method": "call_back", "at": 1795017690,
  "aud": "devicebasedauth.org", "iat": 1795017700 }
```

| Member | Meaning |
|--------|---------|
| `typ` | Always `dba-identity-check/1`. A signature given to approve something has another `typ` and is never a receipt. |
| `question`, `answer` | Always `is_it_them` and `yes`: what the signer said, in the signed text itself. |
| `request`, `request_sha256` | The request, and the digest of the question as shown (§1). |
| `method` | `in_person` or `call_back`. |
| `at` | When they checked, in seconds; not after `iat`. |
| `aud`, `iat` | As in every statement: the audience, and when it was signed. |

There is no member for a name, a number called, a recording or a place, and an extra member is refused:
whoever holds a receipt learns nothing more about the two people.

With the published packages:

```js
import { createIdentityReceipt } from '@devicebasedauth/verify';
const receipt = await createIdentityReceipt({ privateKey, publicJwk, credential, question, method: 'call_back' });
```

A page that uses the browser SDK signs the payload with it:

```js
const payload = await identityReceiptPayload(question, { method: 'call_back' });
const receipt = await dba.signStatement({ aud: 'devicebasedauth.org', payload });
```

## 4. How devicebasedauth.org checks a receipt

In this order; `invalid_receipt` carries the reason in `detail`.

| Code | When |
|------|------|
| `receipt_required` | A "yes" without a receipt. |
| `receipt_needs_device` | The answer is not signed by a device (a browser signed in without one). |
| `invalid_receipt` | `detail` is a code of a statement ([credential.md §10](credential.md#10-device-statements)) checked against the credential that sends it, for the audience `devicebasedauth.org`; or `wrong_type` (another payload `typ`), `invalid_receipt` (a member missing, wrong or extra), `identity_check_expired` (`at` is ten minutes ago or more), `wrong_request` (another request or digest than the one being answered). |
| `agent_not_in_person` | The confirmer is a software agent ([circles.md](circles.md#people-and-agents)) and says `in_person`. |
| `identity_check_too_early` | The request has to wait longer than ten more minutes before it can pass so the check would be too old by then. `confirm_from` says from when it can be checked, in milliseconds. |

Then the general rules of members apply: they were asked, they still share with the owner, their
role is in force, and they have not answered yet.

A check counts for one request and for ten minutes from `at`. While other confirmers are still awaited,
one that runs out no longer counts, and the same person may check again. When everything else has
approved and a check is by then too old, the request is refused with `identity_check_expired`, and
asking again starts a new one.

The receipt is not passed on. The audit log of the account keeps its SHA-256, so that a confirmer who
kept theirs can prove later what was sent. The site learns `method` and `at`
([credential.md §8](credential.md#8-online-authorization)):

```json
{ "kind": "identity", "by": "answer", "checked": [ { "method": "call_back", "at": 1795017690 } ],
  "approvers": [ { "provider": "dba", "subject": "bob", "as": "person" } ], "…": "…" }
```

## 5. What a check does not show

devicebasedauth.org cannot know whether the confirmer placed the call, or checked at all; it knows that
their device signed that they did. Two accounts of one owner are two confirmers to it. The person who
picks confirmers decides how much a check is worth.

Conformance vectors: [`vectors/identity-checks.json`](vectors/identity-checks.json) has `questions` with
their digests, and `receipts`, each checked against the `valid credential` of
[`vectors/credentials.json`](vectors/credentials.json) with its `aud` replaced by `credential_aud`.
