# devicebasedauth.org Project Status

**This file and the two beside it are the single source of truth for project status**:
[status/decisions.md](status/decisions.md) (`D…`) and [status/backlog.md](status/backlog.md) (`B…`).
If another document disagrees with them, they win and the other document is stale.

- **Last audited:** 2026-11-27
- **Production:** live at https://devicebasedauth.org since 2026-11-22; pushes to `main` deploy;
  payments open since 2026-11-25 (`DBA_LAUNCH_APPROVED=true`) while Terms and Privacy are still
  drafts (L11). Runbook: [docs/ops/deployment.md](docs/ops/deployment.md).
- **Overall:** the service, verify libraries (JS, Python, Go), browser SDK (v1.4.0), CLI, samples,
  OIDC provider, gates (B7), accounts without Clerk (B9) and attestation (B5) are built and tested
  (`npm test`, `npm run test:samples`, `npm run test:e2e`). What remains is mostly owner work:
  legal review (L11), an independent security review (L12), npm publishing (L14), live checks on
  real devices and vendor accounts, and the open price decisions D13 and D17. Code work in
  progress: network constraints (B10).
- **B19 local checkpoint:** persistent service-to-circle attachments and announced release are built on `codex/p2pmfa-service-binding-checkpoint`; see [spec/service-circles.md](spec/service-circles.md). Exact initial consent, mandatory uncached circle decisions and owner/operator visibility are covered. HashBin account-wide enforcement and joined acceptance remain. Not deployed.
- Design: [`todo/master_plan.md`](todo/master_plan.md). Prices: [`docs/business/pricing.md`](docs/business/pricing.md).

---

## How this file works

| Symbol | Meaning |
|--------|---------|
| ✅ | Done and verified |
| 🚧 | In progress |
| 🟨 | Implemented; live acceptance or an owner step remains |
| ⬜ | Not started |
| ❓ | Needs a decision or information from the project owner |

**Owner**: `code` (can be done in this repo), `ops` (needs Cloudflare/Clerk/Stripe/DNS access),
`legal` (owner decision).

Rows have stable IDs (`D…` decision, `L…` launch blocker, `S…` soon after launch, `B…` backlog).
Launch blockers and soon-after-launch items are below; decisions are in
[status/decisions.md](status/decisions.md) and the backlog in [status/backlog.md](status/backlog.md).
A change that finishes, starts or discovers an item updates its row in the same commit.
`npm run status` lists the rows that are not done, from all three files.

---

## Launch blockers

| ID | Item | Owner | Status | Notes |
|----|------|-------|--------|-------|
| L1 | Credential and evaluation spec, conformance vectors | code | ✅ | [spec/](spec/): 165 evaluation cases; 10 credential, 7 proof and 10 confirmation signature vectors; run in CI by the JS, Python and Go verifiers |
| L2 | Worker scaffold ported from cronly (route table, local mode, Clerk, Stripe µ$ ledger, API keys, CI) | code | ✅ | `src/`, `.github/workflows/` |
| L3 | Issuer keys, JWKS, `@devicebasedauth/verify`, inspector and playground | code | ✅ | Plus grant builder and request signer |
| L4 | Enrollment (browser SDK, CLI, API), credential registry, dashboard | code | ✅ | Credential export as CSV (formula-safe) and JSON; versioned SDK files are served with one CORS header (`scripts/static-headers.test.js`) |
| L5 | Revocation, status lists on R2, renewal, rotation, delegation limits | code | ✅ | Revoking a credential revokes what it delegated |
| L6 | Online authorize, usage counters, step-up, audience registry | code | ✅ | Audience console shows decisions, sign-ins and spend per month. The decision log keeps only the coarse country of a decision, never coordinates, region or IP (master plan §10) |
| L7 | Docs with CI-executed samples, OpenAPI, CLI, llms.txt, MCP | code | ✅ | Docs code blocks marked `data-sample` are checked against the tested samples; `/llms-full.txt` and `/openapi.json` are generated and drift-tested |
| L8 | OIDC provider; the dashboard signs in with DBA credentials | code | ✅ | Consent page and "use this browser as a device" covered in Playwright |
| L9 | Production: Cloudflare zone, R2 + `status.` domain, Clerk, Stripe, secrets, deploys | ops | 🚧 | Live; push deploys on; Stripe webhook secret set and payments open (`DBA_LAUNCH_APPROVED=true`). Operator dashboard shows a funded balance and a completed subetha sign-in. Fixed generated spec drift that blocked the latest deploy. Registry seed v3 adds missing first-party actions while preserving existing policies/settings; `verify-production` now checks all four catalogs and callbacks. **Left**: remaining live checks in [deployment.md](docs/ops/deployment.md) §3–§4 and [sibling rollout](integrations/README.md). |
| L10 | Cost-safety brake and monitoring | code/ops | 🟨 | The hourly cron runs the cost monitor once a day (02:07 UTC) and again while its report is missing, stale or failed; daily alert when status-list indexes pass 80% allocated (16 shards ≈ 4.2 M issuances; raising `STATUS_SHARDS` in deployment.md §7). **Left**: watch the first real reports |
| L11 | Terms, Privacy, acceptable use (no covert tracking) | legal | 🟨 | Draft pages with entity, address and jurisdiction placeholders (shared operator profile, cronly D7). **Owner**: legal review; `support@devicebasedauth.org`, the contact on both pages, has no MX records — add Email Routing or change it; the Terms still say reviewed terms come "before accepting production payments", which payments being open now contradicts |
| L12 | Security review of issuance, revocation and verification | code/owner | 🟨 | Self-review done; findings and fixes, each with a test, in [docs/security/review-log.md](docs/security/review-log.md). A stolen `dba:session` device is as strong as the owner's session (only `dba:*` issuance needs a recent sign-in). Open: online `/authorize`'s replay cache is in memory. **Independent review still needed** |
| L13 | Website: dashboard, approval and consent pages, developer tools (incl. API explorer), pricing, docs | code | ✅ | 38 Playwright tests in CI; light/dark; 390 px phone width. Approval page and grant builder warn when an area pinpoints a place and offer a coarser one (master plan §10) |
| L14 | Publish `@devicebasedauth/verify` and the CLI to npm | ops | ⬜ | Code ready (the CLI imports `@devicebasedauth/verify` by name; a test checks every CLI module is packed; both have READMEs). No LICENSE file yet although both say MIT. **Owner**: `npm publish -w packages/verify`, then `-w packages/cli` |
| L15 | Records do not outlive what paid for them (master plan §8.3) | code | ✅ | `AccountDO.compact()` (weekly at most, on the account's alarm) drops credentials 13 months after issue (≥ 30 days after expiry), devices with nothing left, audit, ledger and receipt rows older than 13 months, and revoked keys, apps and enrollment tokens 13 months after they stopped working; keeps revoked devices, deposits and summaries. OIDC codes and gate requests are deleted at expiry. Deletes are counted in the prices. `src/compaction.test.js`, `src/alarm-pruning.test.js` |

## Soon after launch

| ID | Item | Owner | Status | Notes |
|----|------|-------|--------|-------|
| S1 | cronly accepts DBA device keys and "Sign in with devicebasedauth.org" | code/owner | 🟨 | Merged and deployed: device keys, access tokens, OIDC linking, device sessions, spend caps, online decisions, revocation webhooks and shared replay cache. Operator funded; revocation webhook registered and signed test delivered (HTTP 204, 2026-11-27). **Done**: all six DO namespaces in the deployed cost monitor and GitHub production variable; public production checks pass. [cronly PR #1](https://github.com/curtcox/cronly/pull/1) propagates the D18 upstream costs and preserves its online-decision floor (58 µ$). **Left**: live link/sign-in/revoke acceptance (owner explicitly deferred it after Clerk refused the `curtcox@gmail.com` sign-in; do not switch accounts without permission), optional audience-owner API key for online-only grants. [Rollout](integrations/README.md); old patch series is historical. |
| S2 | hashbin accepts DBA device keys and "Sign in with devicebasedauth.org" | code/owner | ✅ 2026-11-27 | Direct browser sign-in alongside Clerk deployed in [PR #252](https://github.com/curtcox/hashbin.org/pull/252) (`9f1ea4b`). Live account linking, one-day test device enrollment, device-only balance and protected account access across reloads, revocation refusal and restoration of regular Clerk/Google sign-in verified. Test credential revoked; live checks spent ≈315 µ$ (under the approved $0.01). Revocation webhook signed test HTTP 204. Optional gated/online-only grants still need an audience-owner API key; hashbin S24 tracks broader API acceptance. [Rollout](integrations/README.md). |
| S3 | Recalibrate prices from a month of measured costs | owner | ⬜ | |
| S4 | Mobile sample apps (iOS Secure Enclave, Android Keystore) | code | 🟨 | [Android](docs/samples/android/): Keystore/StrongBox key class and a dependency-free `DbaClient` (enroll, DPoP, renew) run on a JVM in CI. [iOS](docs/samples/ios/): Swift package (Secure Enclave key, App Attest, `DbaClient`) built and run with a software key against a local server in a macOS CI job. **Needs a run on a real iPhone and Android phone** |
| S5 | Python and Go verifier packages | code | ✅ | `packages/verify-python` and `packages/verify-go` (stdlib only) pass every vector in CI; the Go port is also cross-checked against the JS evaluator. Publishing to PyPI and tagging the Go module are owner steps |
| S6 | Issuer signing keys in an external KMS/HSM | ops | ⬜ | |
| S7 | CLI auto-renewal at 2/3 of lifetime | code | ✅ | `headers`, `sign`, `curl`, `token`, `status --online` renew first when due; `dba renew --if-due` for cron; `--no-renew` / `DBA_AUTO_RENEW=0` |
| S8 | Recent re-authentication before sensitive changes; notices of issuance (master plan §10) | code/ops | 🟨 | API keys, `dba:*` credentials, enrollment tokens and raised limits need a Clerk sign-in within 10 minutes, or a dashboard device re-verified through the owner's gates in the last 10 minutes (403 `reverification_required`). Web Push to up to 5 browsers per account: sensitive events at once, other issuances in an hourly digest. Security email through Amazon SES (D9): sensitive events at once, an hourly digest of the rest, 200 µ$ each when the balance covers it; setting `all`/`sensitive`/`off`. **Owner**: SES domain, IAM key and variables (deployment.md §3a); live checks with real browsers and mail |
| S9 | Issuer-key compromise recovery (master plan §10) | code | ✅ | An `ISSUER_KEYS` entry marked `"withdrawn": true` leaves the JWKS and CA bundle and never signs; credentials it signed that the registry holds renew free (`credential.recovered`), forgeries get `unknown_credential`; the SDK (`autoRenew()`/`keyWithdrawn()`, v1.1.0+) and CLI renew by themselves. Runbook [docs/ops/issuer-key-compromise.md](docs/ops/issuer-key-compromise.md). SDK v1.0.0 must not be used. **Gap**: nothing re-signs every status-list shard at once after a withdrawal (a shard re-signs on its next revocation, or when the hourly cron finds it > 12 h old), so verifiers may fail status checks for up to ~12 h; a republish-all when the signing kid changes would close it |
| S10 | `?dry_run=1` on every billable route; balance on billable responses (master plan §7.1) | code | 🟨 | A dry run quotes the operation and price (and the balance for callers with `account:read`). Billable responses add `balance_microdollars` and `X-DBA-Balance-Microdollars` only for callers with `account:read`. **Gap**: `POST`/`PUT /api/v1/address-lists` charge (`address_list` + `address_list_day`) but are not declared `billable` in `API_ROUTES`, so they have no dry run |
| S11 | CLI `dba list` (master plan §7.3) | code | ✅ | Table or `--json`, filters `--status`/`--audience`/`--device`, `--all`; with `DBA_API_KEY` or a device holding `dba:credentials:read` |
| S12 | MCP server OAuth-protected per the MCP authorization spec (master plan §7.4) | code | 🟨 | Protected-resource and authorization-server metadata, stateless dynamic client registration, consent page with read-only scopes by default (needs a recent sign-in), 1-hour access tokens and rotating refresh tokens whose reuse revokes the connection; connections are listed and revocable with API keys. **Left**: a live check with a real MCP client |
| S13 | CLI keeps the device key in the OS secret store or TPM (master plan §5.1) | code | 🟨 | `--key-store auto\|os\|file\|tpm` / `DBA_KEY_STORE`. macOS Keychain and Linux Secret Service (checked on a real Mac; both run in CI by [os-keychain.sh](docs/samples/os-keychain.sh)); Windows DPAPI; else a 0600 file. `tpm` (opt-in): tpm2-tools on Linux, attested by EK credential activation (CI sample [tpm/dba-cli.sh](docs/samples/tpm/dba-cli.sh) on swtpm; a rotated TPM key is unattested until re-enrolled; `dba certificate` refuses); on Windows, CNG's Platform Crypto Provider (not attested yet: no NCryptCreateClaim client). **Needs checks on a Windows PC and a physical Linux TPM** |
| S14 | Operation counts checked against the code (master plan §8.2) | code | ✅ | `src/cost-counts.test.js` measures DO requests and row writes per billable operation against `OPERATIONS` in `src/utils/cost-policy.js` |
| S15 | subetha.us accepts DBA device credentials, "Sign in with devicebasedauth.org" and DBA enrollment | code/owner | ✅ 2026-11-28 | Deployed and live acceptance passed for `@curtcox`: fresh direct DBA OIDC sign-in after test revocations; scoped device publish/subscribe, forbidden-topic and admin refusals; attached signing-key publish/subscribe; shared DPoP replay refusal; revoking the DBA credentials stopped both direct devices and the attached key after status refresh. A topic-limited browser credential correctly cannot attach an unrestricted signing key. Three test credentials revoked; local test devices revoked to stop rent; temporary private keys removed. Dedicated restricted Stripe key and five-event webhook configured; approved $5 checkout credited $4.425 before usage (fee $0.575), exactly once; both payment events delivered HTTP 200; auto-recharge off. [Subetha PR #1](https://github.com/curtcox/subetha/pull/1) (`8ba419e`) isolates shared-merchant top-ups and is deployed. DBA issuance/sign-in checks spent 282 µ$ (within the approved prepaid-credit limit). [Rollout](integrations/README.md); subetha infra docs track staging/CI |
| S16 | Embeddable frame for static web apps without app-origin credentials ([spec](spec/frame.md)); requested_by and subetha:notify | code | 🟨 | Release 1.0 at `/frame/v1/` is deployed and passes public production asset/header/catalog verification. Immutable release 1.1 at `/frame/v1.1/` adds app manifests (B11), deployed with CI green and public asset/header/catalog verification; hashes in `frontend/frame/integrity.json`. Only frame documents are frameable; exact-parent binding, shared-origin warnings, private keys held by the frame. Full local browser suite passes. **Left**: live acceptance with a real embedder against Cronly/Subetha after their existing production release gates; embedders must send disconnect because browsers do not emit MessagePort close. |
