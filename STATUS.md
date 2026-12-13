# devicebasedauth.org status

This file, [status/decisions.md](status/decisions.md) (`D…`) and [status/backlog.md](status/backlog.md)
(`B…`) are the only source of truth for project status. Where another document disagrees, they win.

- **Last audited:** 2026-12-03
- **Production:** live at https://devicebasedauth.org since 2026-11-22; payments open since
  2026-11-25; pushes to `main` deploy ([deployment.md](docs/ops/deployment.md)).
- **Built and tested:** the service, verifiers (JS, Python, Go), browser SDK 1.6.0, embeddable
  frame 1.2, CLI, MCP server, OIDC provider, gates, accounts without Clerk, attestation, joined
  accounts and most of the vendor integrations (behind flags).
- **Left:** mostly owner work — legal review (L11), an independent security review (L12), npm
  publishing (L14), live checks on real devices and vendor accounts
  ([live-checks.md](docs/ops/live-checks.md)), vendor registrations, and open decisions (D2, D8,
  D10, D13, D17, D19). Code in progress: network constraints (B10), the vendor phases (B12–B17),
  P2PMFA circles (B19) and Fragment Kit Slice C (B20); B19 and frame 1.3–1.5 are merged locally, not deployed.

## How these files work

| Symbol | Meaning |
|--------|---------|
| ✅ | Done and verified |
| 🚧 | In progress |
| 🟨 | Built; a live check or owner step remains |
| ⬜ | Not started |
| ❓ | Needs an owner decision |

Owners: `code` (this repo), `ops` (Cloudflare, Clerk, Stripe, DNS, vendor consoles), `legal`,
`owner`. IDs are stable: `L…` launch blockers and `S…` soon after launch (here), `D…` decisions,
`B…` backlog. A change that finishes, starts or discovers an item updates its row in the same
commit. `npm run status` lists every row that is not done. Rows say what is true now and what is
left; history is in git.

## Launch blockers

| ID | Item | Owner | Status | Notes |
|----|------|-------|--------|-------|
| L1 | Credential and evaluation spec with conformance vectors | code | ✅ | [spec/](spec/); every verifier runs the vectors in CI |
| L2 | Worker scaffold from cronly (routes, local mode, Clerk, Stripe µ$ ledger, API keys, CI) | code | ✅ | |
| L3 | Issuer keys, JWKS, `@devicebasedauth/verify`, inspector, playground, grant builder | code | ✅ | |
| L4 | Enrollment (SDK, CLI, API), credential registry, dashboard | code | ✅ | CSV/JSON export |
| L5 | Revocation, status lists on R2, renewal, rotation, delegation | code | ✅ | Revoking a credential revokes what it delegated |
| L6 | Online authorize, usage counters, step-up, audience registry | code | ✅ | Decision log keeps only a coarse country |
| L7 | Docs with CI-executed samples, OpenAPI, llms.txt, MCP | code | ✅ | Generated files are drift-tested |
| L8 | OIDC provider; dashboard signs in with DBA credentials | code | ✅ | |
| L9 | Production: Cloudflare, R2 + `status.` domain, Clerk, tally, secrets, deploys | ops | 🚧 | Live and deploying; `scripts/verify-production` passes. Money moved to tally on 2026-12-09 (tally Phase 2, T13, T14): DBA's Stripe Checkout and webhook are gone, and tally service registered, `DBA_TALLY_KEY` stored, opening credit and matching allowance restored 2026-12-12. Explicit account reads refresh tally outside transactions so the dashboard sees new allocations. **Left**: live checks §3–§4 |
| L10 | Cost-safety brake and monitoring | code/ops | 🟨 | Daily cost monitor (rerun hourly while missing or failed); alert at 80% of status-list capacity. **Left**: watch the first real reports |
| L11 | Terms, Privacy, acceptable use | legal | 🟨 | Drafts with entity placeholders. **Left**: legal review; `support@devicebasedauth.org` has no MX record; the Terms still say reviewed terms come before production payments |
| L12 | Security review of issuance, revocation, verification | owner | 🟨 | Self-review and fixes in [review-log.md](docs/security/review-log.md). Known limit: online `/authorize`'s replay cache is in memory. **Left**: independent review |
| L13 | Website: dashboard, approvals, consent, developer tools, pricing, docs | code | ✅ | Playwright in CI; light/dark; phone width |
| L14 | Publish `@devicebasedauth/verify` and the CLI to npm | ops | ⬜ | Code ready. **Left**: add the LICENSE file (both say MIT), then `npm publish -w packages/verify`, then `-w packages/cli` |
| L15 | Records do not outlive what paid for them | code | ✅ | `AccountDO.compact()` drops expired records after 13 months; deletes are priced in |

## Soon after launch

| ID | Item | Owner | Status | Notes |
|----|------|-------|--------|-------|
| S1 | cronly accepts DBA devices and DBA sign-in | owner | 🟨 | Deployed with revocation webhooks and shared replay cache. **Left**: live link/sign-in/revoke check (deferred by the owner after Clerk refused their sign-in; don't switch accounts without permission). [Rollout](integrations/README.md) |
| S2 | hashbin accepts DBA devices and DBA sign-in | owner | ✅ 2026-11-27 | Live-checked |
| S3 | Recalibrate prices from a month of measured costs | owner | ⬜ | |
| S4 | Mobile samples (iOS Secure Enclave, Android Keystore) | code | 🟨 | Run in CI on a JVM and a macOS simulator build. **Left**: run on a real iPhone and Android phone |
| S5 | Python and Go verifiers | code | ✅ | **Owner**: publish to PyPI, tag the Go module |
| S6 | Issuer signing keys in an external KMS/HSM | ops | ⬜ | |
| S7 | CLI auto-renewal at 2/3 of lifetime | code | ✅ | |
| S8 | Recent re-authentication for sensitive changes; issuance notices | ops | 🟨 | Web Push and SES email built. **Left**: SES domain, IAM key and variables (deployment.md §3a); live checks |
| S9 | Issuer-key compromise recovery | code | ✅ | [Runbook](docs/ops/issuer-key-compromise.md). Gap: status-list shards re-sign within ~12 h of a withdrawal, not at once |
| S10 | `?dry_run=1` and balance on billable routes | code | 🟨 | **Gap**: `POST`/`PUT /api/v1/address-lists` charge but are not declared `billable`, so have no dry run |
| S11 | CLI `dba list` | code | ✅ | |
| S12 | MCP server protected by OAuth | code | 🟨 | **Left**: live check with a real MCP client |
| S13 | CLI keys in the OS secret store or TPM | code | 🟨 | macOS, Linux Secret Service, Windows DPAPI, TPM (attested on Linux). **Left**: checks on a Windows PC and a physical Linux TPM |
| S14 | Operation counts checked against the code | code | ✅ | `src/cost-counts.test.js` |
| S15 | subetha accepts DBA devices, sign-in and enrollment | owner | ✅ 2026-11-28 | Live-checked, including a real deposit |
| S16 | Embeddable frame for static apps ([spec](spec/frame.md)) | owner | 🟨 | Release 1.2 at `/frame/v1.2/`; 1.3 (B19 circle-policy read) at `/frame/v1.3/`, 1.4 (durable gate requests, B20 FK1) at `/frame/v1.4/` and 1.5 (both) at `/frame/v1.5/` built, not deployed. **Left**: live check with a real embedder on cronly or subetha |
