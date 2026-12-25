# Vendor settings of the Worker

What the Worker reads for the vendor integrations, beside the settings every deploy pushes
([deployment.md](deployment.md#how-configuration-reaches-the-worker)). Each stays unset until the owner has
registered with that vendor; a feature whose setting is missing answers 503 and names it. The flags are
set in `PROVIDER_FLAGS`, and what to check before turning one on is in [live-checks.md](live-checks.md).

None has a GitHub mapping: set one by hand, and it stays through later deploys.

```bash
npx wrangler secret put NAME
```

**S** marks a secret. The others are public or harmless, and go the same way so that they are kept in one place.
`scripts/worker-settings.test.js` fails when the code reads a setting that neither page names, or a page names
one that nothing reads.

## GitHub (flag `github_app`)

| Setting | What it is |
|---------|------------|
| `GITHUB_APP_ID`, `GITHUB_APP_SLUG` | The operator GitHub App's number, and its name in `github.com/apps/<slug>` |
| `GITHUB_APP_PRIVATE_KEY` (**S**) | The App's RSA key (PKCS #8 PEM), which signs its requests for installation tokens |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` (**S**) | The App's OAuth client: signing in with GitHub and linking an identity |
| `GITHUB_WEBHOOK_SECRET` (**S**) | Checks the signature on the App's webhooks |
| `SIGSTORE_TRUSTED_ROOTS` | JSON `[{ "name", "der" }]`: the Fulcio CA certificates build attestations are checked against |

## Microsoft (flags `microsoft_operator_app`, `entra_workloads`, `entra_external_mfa`)

| Setting | What it is |
|---------|------------|
| `MS_OPERATOR_CLIENT_ID` | The operator multi-tenant Entra app |
| `MS_OPERATOR_CLIENT_SECRET` (**S**), `MS_OPERATOR_AUTH_MODE` | A client secret, needed only without a federated credential. With `fic` as the mode the workload keys sign in even when a secret is set |
| `MS_OPERATOR_REDIRECT_URI` | The registered redirect, when it is not the default |
| `ENTRA_WORKLOAD_AUDIENCE` | The audience Entra workload tokens must name, when it is not the default |
| `ENTRA_SSO_AUDIENCES` | Comma-separated: audiences of Entra access tokens that an MCP client may trade for a connector token. Unset: refused |
| `ENTRA_MFA_CLIENT_ID` | The client id Entra sends to `/entra-mfa` |
| `ENTRA_MFA_KEYS` (**S**) | JSON `[{ "kid", "jwk" (private RSA), "x5c" }]`: keys of their own for `/entra-mfa` |

## Google (flags `google_operator_client` and the `google_*` flag of each part)

| Setting | What it is |
|---------|------------|
| `GOOGLE_OPERATOR_CLIENT_ID`, `GOOGLE_OPERATOR_CLIENT_SECRET` (**S**) | The operator OAuth client |
| `GOOGLE_OPERATOR_REDIRECT_URI` | The registered redirect, when it is not the default |
| `GOOGLE_RISC_AUDIENCES` | Comma-separated client ids whose security events (Cross-Account Protection) are accepted |
| `GOOGLE_ADDON_AUDIENCES` | Comma-separated client ids of the Workspace add-on, whose ID tokens may be traded for a connector token |
| `GOOGLE_WORKSPACE_ADDON_AUDIENCE`, `GOOGLE_WORKSPACE_ADDON_USER_AUDIENCE` | Audiences of the add-on's system and user ID tokens, when they are not its event address |
| `GOOGLE_WORKSPACE_ADDON_SERVICE_ACCOUNT` | The service account that calls the add-on. Set it: without it any Google token with the right audience is taken for the add-on's |
| `GOOGLE_PUBSUB_TOPIC`, `GOOGLE_PUBSUB_PUSH_ACCOUNT` | The operator's topic (`projects/…/topics/…`) and the service account that signs its pushes |
| `GOOGLE_CHAT_APP` | JSON `{ "project_number", "pool_id", "provider_id", "service_account" }` of the Chat app |
| `DIGITAL_CREDENTIAL_TRUST_ROOTS` | JSON `[{ "id", "name", "spki_sha256" or "cert" }]`: issuers whose digital credentials pass a gate |

## Claude and OpenAI (flags `anthropic_linked_billing`, `anthropic_signin`, `openai_signin`, `chatgpt_mtls`, `operator_payers`)

| Setting | What it is |
|---------|------------|
| `ANTHROPIC_OAUTH_CLIENT_ID` | The Claude OAuth app, for signing in with Claude and for Linked billing. Both also need `WORKLOAD_KEYS` |
| `OPENAI_SIGNIN_CLIENT_ID`, `OPENAI_SIGNIN_CLIENT_SECRET` (**S**) | The client for signing in with ChatGPT |
| `CHATGPT_MTLS_CA` | The CA that ChatGPT's client certificates must come from, bound into its connector tokens |
| `DBA_OPERATOR_PAYERS` | JSON by vendor, the operator's own organizations that pay for `balance` calls, such as `{ "anthropic": { "organization_id": "…" } }` |

## Keys kept apart

| Setting | What it is |
|---------|------------|
| `PROVIDER_SEALING_KEYS` (**S**) | Seals vendor tokens and secrets, in the form of `GATE_SEALING_KEYS`, which is used without it |
| `PROVIDER_DPOP_SEALING_KEYS` (**S**) | Seals the DPoP keys of Google refresh tokens, so that one leaked key opens only one of the two. `PROVIDER_SEALING_KEYS` is used without it |

`GATE_SEALING_KEYS` has probably sealed vendor data by the time either is set. List its keys after the new one, or
what they sealed can no longer be opened.

## Other

| Setting | What it is |
|---------|------------|
| `DOH_ENDPOINT` | The DNS-over-HTTPS resolver for online checks of a device's address, when it is not the default |

## Test hooks

Names ending in `_FETCH`, `CLERK_VERIFY_TOKEN` and the `*_ATTESTATION_TEST_ROOT` settings are set by tests, as functions
or test keys. A deployment cannot set a function, and the test roots count only when `ENVIRONMENT` is `local`.
