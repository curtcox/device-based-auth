# Code samples

These samples run in CI against local Workers (`npm run test:samples` or `npm run test:joined`),
so the docs can include them
without them drifting from the API. The harness approves each enrollment as a local account owner
by reading the approval link the sample prints, exactly as a person would open it; the samples
contain no test hooks.

| Sample | Side | Shows |
|--------|------|-------|
| [`domain-proof.mjs`](domain-proof.mjs) | site operator (Node) | Get and verify a DBA challenge through REST or MCP, publish it on the configured sibling origin, and remove it conditionally. Runs on all three publisher Workers via `npm run test:joined`. |
| [`enroll-and-call.sh`](enroll-and-call.sh) | device (shell) | `dba enroll` for hashbin.org, `dba status`, `dba headers`, `dba curl`, and `dba token` for curl-only scripts. |
| [`signup-and-recover.sh`](signup-and-recover.sh) | device (shell) | An account made with only this machine and a deposit, no sign-in provider: `dba signup` (prints a recovery sheet), `dba curl` for `whoami` and the balance, then `dba recover` with a recovery code onto a second profile, as if the first machine were lost. |
| [`device.mjs`](device.mjs) | device (JavaScript) | Make a non-extractable WebCrypto key, send a signed enrollment request, poll for approval, sign requests with a DPoP proof. Used by `verify-request.mjs` and by the harness. |
| [`verify-request.mjs`](verify-request.mjs) | relying party (Node) | `createVerifier({ issuer, audience: 'hashbin.org' })` allowing a granted action and denying a replayed proof, an action that was not granted, and a request with no credential. |
| [`device-to-device/portal-example.mjs`](device-to-device/portal-example.mjs) | two owners and three devices (CLI and Node) | The whole story: Bob's phone asks Alice's hidden portal, through SubEtha or a stand-in, to let in Bob's laptop. Invitations, home links, a role, a message that pays its own way, a mutual handshake, a device session, and Bob taking the access back. `npm run test:joined` runs it through a real local SubEtha. |
| [`device-to-device/menu-example.mjs`](device-to-device/menu-example.mjs) | a site and three devices (CLI and Node) | No owner at all: a screen enrolled from an invitation may show a restaurant's menu, and a waiter's tablet may turn the page on that screen only. |
| [`device-sign-in.mjs`](device-sign-in.mjs) | a site and three devices (Node) | A site that signs devices in, each as its own user: the OpenID Connect flow with `createOidcClient`, the same device twice, two devices of one account, and a device that may only ask. |
| [`device-peers.mjs`](device-peers.mjs) | three devices (Node) | Two devices prove to each other which device they are (`createPeer`), an impostor and a device without the grant are refused, and a server proves which device answered (`createServerProof`). |
| [`device-roles.mjs`](device-roles.mjs) | an owner and five devices (Node) | A job one server does at a time: a role with room for one, a second server refused (`role_full`), and a phone that may ask for any device in another role. |
| [`device-messages.mjs`](device-messages.mjs) | two devices (Node) | One device asks another to act through a channel neither trusts: `createMessage`, then `createVerifier({ names }).verifyMessage` offline, refusing a repeat, an action not granted and a message for someone else. |
| [`verify-net.mjs`](verify-net.mjs) | relying party (Node) | Network rules enforced offline: a `node:http` site reads the client's address from the socket (not a header), and `createVerifier({ rtt: { secret } })` times the device with a DPoP nonce. A write from loopback within 1000 ms is allowed; a device that answers in 1.5 s, a delete allowed only from 203.0.113.0/24, and the same delete claiming that address in `CF-Connecting-IP` are refused. |
| [`rtt-echo.mjs`](rtt-echo.mjs) | relying party and device (Node) | A site answering `DBA-RTT-Challenge` with `rttEcho` (an echo signed by its audience's server key), and a device timing it with `verifyRttEcho` and checking a grant's `net.server.latency` with `meetsServerRules`: a signed echo passes, an echo of another challenge or one checked against another key does not count. |
| [`relay.mjs`](relay.mjs) | relay and relying party (Node) | A relay in front of a service: an office gateway enrolled with a relay credential (the harness approves it with egress `127.0.0.0/8`), a device whose grant needs `net.client.route` through it, a gateway that signs a `dba-hop+jwt` for each request it forwards, and a service verifying offline. Through the gateway is allowed; straight to the service, or with a hop the device signed itself, is refused. |
| [`worker-middleware.mjs`](worker-middleware.mjs) | relying party (Cloudflare Worker) | An `export default { fetch }` Worker that guards routes by action, returning 401/403 with reasons, and the account, device and caveats on success, and applies revocation webhooks. The harness imports it, calls `fetch` with `Request`s, and points hashbin.org's webhook at it to check a revocation arrives. |
| [`gate-webhook.mjs`](gate-webhook.mjs) | approval service (Node) | A webhook gate: an HTTP service that verifies devicebasedauth.org's signed gate requests (`dba-gate+jwt`, issuer JWKS) and answers allow or deny at once, or `202` and later a signed answer (`dba-gate-answer+jwt`) to the request's callback, with signed evidence for the site if it has any. The harness registers it as a gate, enrolls a device whose grants need it, and asks hashbin.org's online check for an action it approves, one it refuses and one it answers late, whose evidence it checks as the site. |
| [`address-webhook.mjs`](address-webhook.mjs) | address service (Node) | An address webhook (`purpose: "address"`): verifies devicebasedauth.org's signed address checks (`dba-addrcheck+jwt`) and answers with a JWS signed by its own key (`dba-addrcheck-answer+jwt`, `{ jti, allow, cache_s }`). The harness registers it, enrolls a device whose grant allows one range inline and asks the service for others, and checks hashbin.org's online decisions: inline range without asking, allowed then cached, refused, and refused once the service is gone. |
| [`address_webhook.py`](address_webhook.py) | address service (Python) | The same address webhook with `http.server` and the JWS helpers from `gate_webhook.py`: verifies `dba-addrcheck+jwt` against the JWKS and answers a signed `{ jti, allow, cache_s }`, allowing 203.0.113.0/24. It prints its URL and key, then a line per check; the harness runs the same four checks. |
| [`approve-from-cli.sh`](approve-from-cli.sh) | device (shell) | Two CLI profiles: a "phone" with `dba:approvals:answer` added as a gate (`dba gates add`, with an API key), and a "laptop" whose credential the owner approves with `confirm`. `dba confirm` waits while `dba approvals` / `dba approvals allow` answer from the phone; `dba headers` then sends `DBA-Confirmation`. The harness passes the `confirm` the owner chooses on the approval page. |
| [`gate_webhook.py`](gate_webhook.py) | approval service (Python) | The same webhook gate with `http.server`, `cryptography` and `requests`: verifies `dba-gate+jwt` against the JWKS (raw `r‖s` → DER), answers at once or `202` and later signs a `dba-gate-answer+jwt` for the callback. It prints its URL and public key; the harness registers it and runs the same three checks. |
| [`python_device.py`](python_device.py) | device (Python) | ES256 JWS by hand with `cryptography` (DER → raw `r‖s`), enrollment and polling with `requests`, then a DPoP proof with `ath` to call `GET /api/v1/whoami`. |
| [`android/`](android/) | device (Android, Java) | `AndroidKeystoreKeys` makes a non-exportable P-256 key in the Android Keystore (StrongBox when present) with an attestation challenge and returns its certificate chain for key attestation; `DbaClient` (JDK + Android API 26 classes only, no dependencies) fetches an attestation challenge, enrolls, polls, signs DPoP proofs and renews. CI runs `DbaClient` on a JVM with a software key (`Main.java`, via `run.sh`) and type-checks the Keystore class against stubs of the Android API in `jvm-stubs/`. `LocalFrames` frames handshakes and messages for a device nearby, as QR codes or Bluetooth chunks ([spec](../../spec/local-channels.md)). |
| [`ios/`](ios/) | device (iOS, Swift) | A Swift package (iOS 15+; Foundation, CryptoKit, DeviceCheck): `SecureEnclaveKeys` makes the P-256 key in the Secure Enclave and keeps only its encrypted handle in the Keychain (this device only); `AppAttest` binds the key's thumbprint into an Apple App Attest attestation; `DbaClient` fetches an attestation challenge, enrolls, polls, signs DPoP proofs and renews. A CI job on macOS builds it, type-checks the library for iOS, and runs `DbaClient` with a software key (`Sources/dba-sample/main.swift`, via `run.sh`). `LocalFrames` frames handshakes and messages for a device nearby, as QR codes or Bluetooth chunks ([spec](../../spec/local-channels.md)). |
| [`tpm/`](tpm/enroll-tpm.sh) | device (Linux shell, TPM 2.0) | With tpm2-tools: a P-256 key generated in the TPM, EK credential activation as key attestation (`POST /api/v1/enrollments/tpm-activation`, `tpm2_activatecredential`), enrollment with `format: "tpm-ek"`, then `whoami` with a DPoP proof. Every signature is `tpm2_sign`; the key never leaves the TPM. CI runs it on swtpm (`swtpm.sh`) with an EK certificate from a throwaway CA the local server trusts (`TPM_EK_TEST_CA`). |
| [`tpm/dba-cli.sh`](tpm/dba-cli.sh) | device (CLI, TPM 2.0) | The same with the `dba` CLI: `dba enroll --key-store tpm` (key made in the TPM, attested by EK credential activation, key.json holding only the TPM's blobs), then `dba curl` with the TPM signing each proof. Also run on swtpm in CI. |
| [`os-keychain.sh`](os-keychain.sh) | device (shell, macOS or Linux desktop) | `dba enroll --key-store os`: the private key in the macOS Keychain or the Secret Service (GNOME Keyring), key.json with only the public key and the entry's name, `dba curl` signing with the stored key, `dba renew --rotate` moving it to a new entry and `dba revoke` removing it; each step checked with `security` or `secret-tool` directly. It writes to your real keychain, so the harness runs it only with `DBA_SAMPLES_OS_KEYCHAIN=1` (CI does, on both systems). |
| [`workload.mjs`](workload.mjs) | owner and CI job (Node, CLI) | Keyless workloads (task B17 wave 0): a GitHub trust policy matched by numeric repository ids, then `dba workload token` in a job exchanging the runner's OIDC token for a credential (no stored secret); then a Google Cloud and an Azure provider link, each printing the one rule to add (`gcloud` / `az`), going live only after a random subject is refused, and handing out a vendor token. The harness gives the job a GitHub runner's environment and stands in for GitHub, Google STS and Entra ([`scripts/sample-vendors.mjs`](../../scripts/sample-vendors.mjs), reached through `LOCAL_VENDOR_ORIGIN`, which only a local server reads); it adds the vendor rules from the snippets the sample prints. |
| [`go_verify/`](go_verify/main.go) | relying party (Go, standard library) | Verify a credential's ES256 signature against the JWKS, check issuer and expiry, print its grants. (Signature and claims only: proofs and revocation are left to the spec.) |

## Running them

All samples read `DBA_ORIGIN` (default `https://devicebasedauth.org`).

```sh
npm run test:samples                      # all of them, against a fresh local server on :8788
DBA_SAMPLES_VERBOSE=1 npm run test:samples   # also print each sample's output
DBA_SAMPLES_STRICT=1 npm run test:samples    # fail, rather than skip, when python3, go, a JDK or swtpm/tpm2-tools is missing
DBA_SAMPLES_ONLY=verify-request.mjs,go_verify npm run test:samples   # only these (names as in run-samples.mjs)
DBA_SAMPLES_PORT=8790 npm run test:samples   # another port for the local server
```

The harness uses routes that exist only on a local server: `Authorization: LocalDev <name>` to act
as an account owner, `POST /api/v1/dev/deposit` to fund it, and `POST /api/v1/dev/fresh-object`
before each sample, so every client meets the DPoP nonce challenge a newly started account object
asks for. In place of the card payment, `dba signup` itself calls `POST /api/v1/dev/signup-paid` when
the server says it is local.

To run one by hand, start the local server (`npm run dev:local`, port 8787), then for example
`DBA_ORIGIN=http://localhost:8787 node docs/samples/verify-request.mjs`, and approve the printed
link while signed in to the local site.

The Python samples need `pip install cryptography requests`; the Go sample needs Go 1.24+; the Android
sample needs a JDK 17+ (`bash docs/samples/android/run.sh`); the TPM samples need tpm2-tools 5, jq
and openssl, and access to a TPM (in the harness: swtpm and swtpm-tools instead); the iOS sample needs macOS with Xcode 15+
(`bash docs/samples/ios/run.sh`; elsewhere it is skipped, and CI runs it alone with `DBA_SAMPLES_ONLY=ios`).
The keychain sample needs `security` (macOS) or `secret-tool` with an unlocked keyring (Linux):
`DBA_SAMPLES_OS_KEYCHAIN=1 DBA_SAMPLES_ONLY=os-keychain.sh npm run test:samples`.
