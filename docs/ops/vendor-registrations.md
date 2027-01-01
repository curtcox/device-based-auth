# Vendor registration packet (D23, D26, D29, D32, D35)

Ready-to-paste entity details, endpoints, and post-registration settings for registering
`devicebasedauth.org` with each vendor under the operating LLC. Every secret name is verified
against code in [vendor-settings.md](vendor-settings.md); live checks after enabling a flag are in
[live-checks.md](live-checks.md).

## Shared entity details

| Field | Value |
|-------|-------|
| Legal entity name | `CONCURRENT VIRTUAL ENTERPRISES LLC` |
| Entity type | Missouri single-member LLC (United States) |
| Registered postal address | `7425 AMHERST UNIVERSITY CITY MO 63130` |
| Governing jurisdiction | `State of Missouri, United States` |
| Contact / privacy / support email | `curtcox@gmail.com` |
| Authorized signer | `CONCURRENT VIRTUAL ENTERPRISES LLC, by Curt Cox, Member` |
| App name / publisher | `devicebasedauth.org` |
| Homepage URL | `https://devicebasedauth.org` |
| Terms of Service URL | `https://devicebasedauth.org/terms.html` |
| Privacy Policy URL | `https://devicebasedauth.org/privacy.html` |
| Workload OIDC issuer | `https://devicebasedauth.org/workload` |
| Workload JWKS | `https://devicebasedauth.org/workload/jwks.json` |
| Standard OIDC discovery | `https://devicebasedauth.org/.well-known/openid-configuration` |
| Default identity-link redirect URI | `https://devicebasedauth.org/app.html` |

---

## 1. GitHub (`^D23`, plan [github_integration.md](../../todo/github_integration.md))

**The short way** makes the App with the settings below and gives the Worker its six secrets without
showing them: `node scripts/create-github-app.mjs` (add `--org NAME` for an organization). Confirm on
GitHub's page, then do the flag in step 3. It needs `npx wrangler login` and Node 26. Its tests use a
stand-in for GitHub; the first real run is the owner's. The rest of this section is the same by hand.

1. **Create the GitHub App** (under a GitHub org owned by `CONCURRENT VIRTUAL ENTERPRISES LLC` or your operator org):
   - **App name:** `devicebasedauth.org` (slug becomes `GITHUB_APP_SLUG`)
   - **Homepage URL:** `https://devicebasedauth.org`
   - **Callback URL (User authorization):** `https://devicebasedauth.org/app.html`
   - **Webhook URL:** `https://devicebasedauth.org/api/v1/github/webhook`
   - **Webhook secret:** generate 32 random bytes (`GITHUB_WEBHOOK_SECRET`)
   - **First pilot:** install on one test repository. Verify account linking, repository reads, and creating one check run. Request only the permissions these checks need, including Contents read and Checks write.
   - **Webhook events:** receive `installation` and `installation_repositories` events. As the live checks expand, add `organization`, `membership`, and repository events as needed (`push`, `pull_request`, `issues`, `release`, `workflow_run`, `check_run`, `check_suite`).
   - **Additional permissions:** use the minimum level each new catalog action requires (`contents`, `issues`, `pull_requests`, `checks`, `actions`, `attestations: read`, `members: read`, `metadata: read`).
   - Generate a private key (convert PKCS #1 to PKCS #8 PEM if needed: `openssl pkcs8 -topk8 -nocrypt -in key.pem -out pkcs8.pem`)
2. **Optional listings & partner programmes:**
   - Free GitHub Marketplace listing (requires verified publisher domain `devicebasedauth.org`)
   - GitHub Secret Scanning partner programme: alert endpoint `https://devicebasedauth.org/api/v1/github/secret-scanning` (token prefixes `dbak_`, `dbae_`)
3. **Wire secrets & flag:**
   - `npx wrangler secret put` for `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET` (and `SIGSTORE_TRUSTED_ROOTS` if overriding Fulcio roots)
   - Add `"github_app": true` (and `"github_directory": true`, `"github_secret_scanning": true` once enrolled) to GitHub var `DBA_PROVIDER_FLAGS` and deploy.

---

## 2. Anthropic / Claude (`^D26`, `^link-claude`, plan [anthropic_integration.md](../../todo/anthropic_integration.md))

1. **Operator Claude Console organization:** open or confirm the Claude Console organization billed to `CONCURRENT VIRTUAL ENTERPRISES LLC` with a hard monthly spend limit.
2. **Register the OAuth app ("Link Claude" — self-serve beta):**
   - Portal: [platform.claude.com/customers/oauth-apps](https://platform.claude.com/customers/oauth-apps) (Admin role)
   - **App name:** `devicebasedauth.org`
   - **Type:** Confidential client, **Sign in with Claude for individuals**. Use test accounts for the first pilot. Once sign-in works, bring Linked Billing back to Curt for a separate decision.
   - **Redirect URI:** `https://devicebasedauth.org/app.html`
   - **Homepage / Terms / Privacy:** the URLs in the table above
   - Create a client secret (or configure workload key federation with issuer `https://devicebasedauth.org/workload`, subject `dba:operator:anthropic`)
   - When opening beyond test accounts, verify domain `devicebasedauth.org` via DNS and submit for review.
3. **Operator-paid broker (`operator_payers`, optional):**
   - Add a federation rule in the operator Claude org matching issuer `https://devicebasedauth.org/workload` and subject `dba:operator:anthropic`.
   - Record `{ "anthropic": { "organization_id": "…", "federation_rule_id": "…" } }` in `DBA_OPERATOR_PAYERS`.
4. **Wire secrets & flags:**
   - `npx wrangler secret put` for `ANTHROPIC_OAUTH_CLIENT_ID`, `ANTHROPIC_OAUTH_CLIENT_SECRET`
   - Add `"anthropic_signin": true` to `DBA_PROVIDER_FLAGS` for the pilot. Enable `anthropic_linked_billing` only after Curt approves it. Enable `operator_payers` when its separate setup is ready.
   - Directory submissions: Claude Connectors directory and MCP registry entry.

---

## 3. OpenAI / ChatGPT / Codex (`^D29`, `^link-chatgpt`, plan [openai_integration.md](../../todo/openai_integration.md))

**First pilot (owner, 2026-12-31):** check eligibility for Sign in with ChatGPT first. If approved, verify linking and unlinking with test accounts. Directory submission and operator-paid usage each require a separate owner decision.

1. **Operator OpenAI organization:** billed to `CONCURRENT VIRTUAL ENTERPRISES LLC` with a hard monthly spend cap.
2. **Sign in with ChatGPT (`^link-chatgpt`):**
   - Request a website client ID at [developers.openai.com/siwc/request-client-id](https://developers.openai.com/siwc/request-client-id) as `CONCURRENT VIRTUAL ENTERPRISES LLC` for `https://devicebasedauth.org` (redirect URI `https://devicebasedauth.org/app.html`).
   - Before enabling `openai_signin`, verify the authorization/token URLs in `src/services/identity-signin.js` against OpenAI's published website guide.
3. **Custom OIDC issuer (WIF) & ChatGPT MCP / Plugin directory:**
   - Request custom OIDC issuer enablement for `https://devicebasedauth.org/workload` (JWKS `https://devicebasedauth.org/workload/jwks.json`).
   - Submit the MCP server (`https://devicebasedauth.org/mcp` / `/mcp/all`) to the ChatGPT directory; set `CHATGPT_MTLS_CA` if enabling `chatgpt_mtls`.
   - Review OpenAI's no-reselling clause before enabling `operator_payers` for OpenAI models.
4. **Wire secrets & flags:**
   - `npx wrangler secret put` for `OPENAI_SIGNIN_CLIENT_ID`, `OPENAI_SIGNIN_CLIENT_SECRET`, `CHATGPT_MTLS_CA`, `DBA_OPERATOR_PAYERS`
   - Enable `"openai_signin": true` / `"openai_wif": true` / `"chatgpt_mtls": true` in `DBA_PROVIDER_FLAGS`.

---

## 4. Microsoft 365 / Entra / Azure (`^D32`, plan [microsoft_integration.md](../../todo/microsoft_integration.md))

1. **Microsoft Partner Center & operator Entra tenant:**
   - Enroll `CONCURRENT VIRTUAL ENTERPRISES LLC` in Microsoft AI Cloud Partner Program and complete **Publisher Verification** (MPN ID) and **Publisher Attestation** (M365 App Compliance).
2. **Multi-tenant Entra app registration (`microsoft_operator_app`):**
   - **Name:** `devicebasedauth.org`
   - **Supported account types:** Accounts in any organizational directory (multi-tenant)
   - **Redirect URI (Web):** `https://devicebasedauth.org/app.html`
   - **Federated Identity Credential (preferred, keyless):** issuer `https://devicebasedauth.org/workload`, subject `dba:operator:microsoft`, audience `api://AzureADTokenExchange` (`MS_OPERATOR_AUTH_MODE=fic`), or generate a client secret (`MS_OPERATOR_CLIENT_SECRET`).
   - **Notification / lifecycle URLs** (per watch route): `https://devicebasedauth.org/api/v1/microsoft/notifications/:ref` and `https://devicebasedauth.org/api/v1/microsoft/lifecycle/:ref`
3. **Entra External MFA (`entra_external_mfa`, optional):**
   - Discovery: `https://devicebasedauth.org/entra-mfa/.well-known/openid-configuration`
   - JWKS: `https://devicebasedauth.org/entra-mfa/jwks.json`
   - Set `ENTRA_MFA_CLIENT_ID` and `ENTRA_MFA_KEYS` (RS256 key + `x5c`).
4. **Store & Marketplace listings (`^teams-app`, `^microsoft-listings`):**
   - Teams app & bot (built once Store listing begins), Microsoft AppSource / Commercial Marketplace (list-only), Power Platform certified connector, `winget` submission (`packaging/winget/`).
5. **Wire secrets & flags:**
   - `npx wrangler secret put` for `MS_OPERATOR_CLIENT_ID`, `MS_OPERATOR_AUTH_MODE` (`fic`) or `MS_OPERATOR_CLIENT_SECRET`, `ENTRA_SSO_AUDIENCES`, `ENTRA_MFA_CLIENT_ID`, `ENTRA_MFA_KEYS`
   - Enable `"microsoft_operator_app": true` (and `"entra_workloads"`, `"entra_directory"`, `"entra_external_mfa"` as verified) in `DBA_PROVIDER_FLAGS`.

---

## 5. Google Workspace / Cloud / Chrome / Android (`^D35`, plan [google_integration.md](../../todo/google_integration.md))

1. **Google Cloud organization & OAuth consent screen:**
   - Create/verify the Google Cloud project under `CONCURRENT VIRTUAL ENTERPRISES LLC` with billing attached.
   - **OAuth consent screen:** App name `devicebasedauth.org`, user support & developer email `curtcox@gmail.com`, authorized domain `devicebasedauth.org`, Homepage / Terms / Privacy URLs from the shared table.
   - **Web OAuth client:** redirect URI `https://devicebasedauth.org/app.html` (`GOOGLE_OPERATOR_CLIENT_ID`, `GOOGLE_OPERATOR_CLIENT_SECRET`).
   - Complete brand verification and sensitive/restricted scope verification (compliance with Google API Services User Data Policy / Limited Use).
2. **RISC (Cross-Account Protection):**
   - Register receiver endpoint `https://devicebasedauth.org/api/v1/ssf/google` and set `GOOGLE_RISC_AUDIENCES` to the OAuth client IDs.
3. **Workspace Add-on, Chat app, Pub/Sub & Wallet:**
   - HTTP Workspace Add-on manifest: `https://devicebasedauth.org/workspace-addon/manifest.json`; event URL: `https://devicebasedauth.org/workspace-addon/event`
   - Pub/Sub push endpoint (Forms/Gmail watches): `https://devicebasedauth.org/api/v1/google/push`
   - Set `GOOGLE_WORKSPACE_ADDON_SERVICE_ACCOUNT`, `GOOGLE_ADDON_AUDIENCES`, `GOOGLE_PUBSUB_TOPIC`, `GOOGLE_PUBSUB_PUSH_ACCOUNT`, `GOOGLE_CHAT_APP`, `DIGITAL_CREDENTIAL_TRUST_ROOTS` as enabled.
4. **Listings & developer accounts:**
   - Google Workspace Marketplace, Chrome Web Store (`packages/chrome-extension/`), Google Play Console / Android developer verification (as `CONCURRENT VIRTUAL ENTERPRISES LLC`), Google Wallet relying party for `digital_credential` gate.
5. **Wire secrets & flags:**
   - `npx wrangler secret put` for the settings above and enable `"google_operator_client": true` (and the per-feature `google_*` flags) in `DBA_PROVIDER_FLAGS`.
