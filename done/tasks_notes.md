# Notes of finished tasks

The full notes of finished tasks whose entries in [TASKS.md](../TASKS.md) were shortened to fit its size
limit. Moved 2026-12-15; TASKS.md stays the only record of status.

## Customer-supplied issuer CAs ^B6 who:claude done:2026-12-13

- Owner 2026-12-13: an account's own CA (or intermediate) uploaded, and POST /api/v1/certificate issues device client certs chained to it (mTLS for IoT, API Shield).
- [Plan](customer_ca_mtls.md) CA1–CA4: DBA makes the CA key and a CSR, the owner signs it in their PKI. Owner 2026-12-13: CSR only (no key uploads); a year of storage folded into ca_create/ca_upload
- CA1 done 2026-12-13: src/services/customer-ca.js (key, CSR, chain checks), fixtures from scripts/generate-ca-fixtures.mjs; next CA2 (routes, storage, prices)
- CA2 next: pattern is address lists (src/api/address-lists.js, account/address-lists.js); new scopes certificates:read/write in first-party.js need a registry SEED_VERSION bump + digest; prices in pricing.js + cost-policy.js + cost-counts.test.js + node scripts/generate-prices.mjs
- CA2 done 2026-12-13: /api/v1/cas routes, sealed keys, certificates:read/write (seeded:v22), ca_create 35/ca_upload 111 µ$ proposed; next CA3 (POST /api/v1/certificate { ca }: unseal key, issuer_name from the record, cap at not_after, audiences)
- CA3 done 2026-12-13: POST /api/v1/certificate { ca } signs under the customer CA (fits token counts); next CA4 (dashboard page, dba ca CLI, docs page + spec §6a, Python sample)
- CA1–CA4 done 2026-12-13: /api/v1/cas, POST /api/v1/certificate { ca }, dashboard #cas, dba ca, docs/certificates.html, spec §6a, CI sample customer-ca.mjs (openssl verify + mTLS server trusting only the owner's root); prices ca_create/ca_upload proposed

## subetha Chat `app` mode delivery, subetha keyless FCM consumer, sibling DBSC endpoints who:claude done:2026-12-15

- subetha `google` ingest done 2026-12-14 (subetha 7ff1dc1: Pub/Sub push to /v1/ingest/google/<id>, Google OIDC token for the source's service account).
- Keyless FCM done 2026-12-15: DBA 4933ed9 (link-scoped dba:links:token grants with a monthly cap), subetha 6d0514d (fcm push credential with dba_link). Left: Chat app mode delivery, sibling DBSC endpoints; live FCM check stays with D35
- Chat app mode outbound done 2026-12-15 (DBA 9ecfb7e, subetha 98052b0; live check in docs/ops/live-checks.md §3). Left: sibling DBSC endpoints; Chat inbound messages → topic
- DBSC premise check 2026-12-15: hashbin (hbs_ bearer), subetha (API token) and cronly sign-ins hand back bearer tokens, not cookies, so DBSC has nothing to bind until a sibling moves its sign-in session to cookies; asked the owner
- Keyless FCM (DBA 4933ed9, subetha 6d0514d); Chat app mode outbound (DBA 9ecfb7e, subetha 98052b0) and the binding account's own inbound messages as google.event chat.message site events (this commit); sibling DBSC dropped by the owner 2026-12-15 (bearer-token sign-ins). Live checks stay with D35 (docs/ops/live-checks.md §3)

## Network constraints ^B10 who:claude done:2026-12-13

- ([plan](network_constraints.md) §13a, N1–N9).
- **Built**: N1 `net` rule in the spec and three verifiers; N2 timed round trips; N3 named address lists; N4 DNS addresses in the verify library; N5 relays and signed hops (`dba relay`); N6 webhook address check online; online DNS; N7 server rules in the CLI and SDK; N8 net on dba:* grants, confirm.net and sign-in CIDRs; N9 `dba address-lists`, `dba net test`, SDK v1.7.0, the dashboard's Address lists page, builder `net`, playground inputs, the verify-net, rtt-echo, relay and Python address-webhook samples, playground routes and net vectors.
- What is left is ^net-followups.
- Verifier IP source safe off Workers (trustProxyHeaders) and N6 done 2026-12-13; address_check price proposed (D17)
- N1–N9 built and tested (vitest, Playwright, CI samples, net vectors); follow-ups in ^net-followups

## More DBA wave-1 examples: worker verification, enrollment tokens (address lists done) done:2026-12-13

- address-lists example done (read + priced from public quotes; ?dry_run=1 steps would trip the runner's quote confirmation). Left: worker verification, enrollment tokens
- address-lists done. Enrollment tokens: reading them back needs dba:credentials:issue, too much for the runner; owner call: let GET /api/v1/enrollment-tokens accept credentials:read? Worker verification cannot replay in Preview (redacted JWTs)
- Owner 2026-12-13: keep enrollment-token reads behind credentials:issue; no enrollment-token example
- Address lists done; enrollment-token example dropped (owner 2026-12-13); worker verification cannot replay in Preview (redacted JWTs) and runs in CI as docs/samples/worker-middleware.mjs; closed by owner 2026-12-13

## Fix the subetha calls in the Chrome extension, Office add-in and SPFx web parts (wrong paths and topic check) ^subetha-client-paths who:claude done:2026-12-15

- They read and publish at /v1/topics/{topic}/messages, which subetha.us does not serve (reads are GET /{topic}/json, publishes POST /{topic}); the extension's topic check refuses names like @alice/news; check how subetha accepts their DBA credentials. Unreleased packages (Web Store, AppSource listings wait on D32/D35)
- Extension polls GET /{topic}/json?poll=1 (NDJSON), Office publishes POST / with a JSON envelope, SPFx polls the same; topic check is subetha's grammar (@handle/name, t_…); Office/SPFx send Authorization: DBA (they sent DPoP <cred>, refused by every site); grants and Studio steps use real actions (subetha:subscribe/publish, cronly:change)
