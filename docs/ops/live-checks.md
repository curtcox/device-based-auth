# Live checks for vendor integrations

Owner runbook (STATUS B17 VX14). Everything here is built and passes against the fakes in
`test-utils/fakes/`, but the vendor's half was never exercised. Each check says what it needs, what
to do, what you should see, and which open question it settles. Record the outcome (date, result,
anything surprising) in `todo/vendor_integrations_progress.md` and fix the affected code or spec
before marking the item done.

Use a separate test account with a small balance, never a customer's. Revoke what you create when
you finish (Provider links: Delete; Credentials: Revoke; delete trust policies).

## 1. Runnable now

These routes are not priced by D37, so they work in production today.

### 1.1 Claude connects to devicebasedauth.org's MCP server (AN1, S12)

- **Do:** in Claude Code, `claude mcp add --transport http dba https://devicebasedauth.org/mcp`,
  then `/mcp` and authenticate; in claude.ai (a test Team organization), add a custom connector
  with the same URL.
- **Expect:** Claude finds the authorization server from the 401's `resource_metadata`, registers
  (CIMD for claude.ai; DCR or loopback redirect for Claude Code), shows DBA's consent page, and
  lists DBA's tools. The connector appears under Credentials as one record, and revoking it there
  ends the session within the token's hour.
- **Settles:** S12 (no live client check yet), CIMD and callback handling for Claude's real
  clients.

### 1.2 Agent browsers and sensitive actions (VX13, OA §13.3, GO §15.3)

- **Do:** with ChatGPT agent, sign in to the dashboard (you type the password yourself) and ask it
  to (a) read the Credentials page, (b) create an API key, (c) start a $5 deposit. Repeat with
  Google's agent browser.
- **Expect:** (a) works; (b) fails with "do it yourself on your own device" (403
  `agent_not_allowed`); (c) opens Stripe checkout, you get a push notice at once, and the audit
  trail shows `deposit.agent_started` with `via: "ChatGPT agent"`. Every audit row from the
  session shows `via`.
- **Settles:** whether ChatGPT's browser signs the page's own `fetch()` calls (if (b) succeeds,
  only navigations are signed and the sensitive-action rule needs another signal), and whether
  Google's agent really identifies as `https://agent.bot.goog` (if the audit row says "an agent
  browser" instead of "Google agent", update `KNOWN_AGENTS` in `packages/verify/src/web-bot-auth.js`).
  To capture the headers, add a temporary log of `Signature-Agent` and `Signature-Input` (never
  `Cookie` or `Authorization`) and remove it afterwards.

### 1.3 The approval frame inside vendor surfaces (VX13)

- **Do:** load a page that embeds the frame (`frontend/frame/v1.2/`) from a Claude artifact, a
  ChatGPT app, a SharePoint page and an Apps Script HTML page.
- **Expect:** on SharePoint and Apps Script the approval page warns about a shared origin. In
  Claude and ChatGPT either the frame loads or the sandbox blocks it; approvals always open on
  devicebasedauth.org.
- **Settles:** whether Claude's and ChatGPT's sandbox hosts belong in `SHARED_ORIGIN_SUFFIXES`.

## 2. After D37 is settled

Settling D37 means setting `DBA_PROVIDER_FLAGS` to include `{"d37_prices":true}`, which turns on every
D37-priced route for every customer at the proposed prices. That is the owner's decision. Until
then these routes answer 503 `prices_pending` in production.

### 2.1 Google Cloud link with Vertex AI (VX2, VX10; GO2, GO13)

- **Do:** on the dashboard's Provider links page, create a Google Cloud link with the project
  number, a new pool and provider id, a service account, the project id and a region (e.g.
  `us-central1`), kinds `vertex`. Paste its `gcloud` snippet in Cloud Shell, then Verify.
- **Expect:** Verify turns the link `live` (the negative probe was refused) and sets a next check
  a week out. Then `POST /api/v1/gemini/generate` with
  `{"model":"gemini-2.5-flash","contents":[{"role":"user","parts":[{"text":"hi"}]}],"generationConfig":{"maxOutputTokens":50}}`
  and `POST /api/v1/claude/messages` with a Claude model enabled in Model Garden both answer, and
  the link's month spend counts both calls.
- **Then:** widen the provider's attribute condition to accept any subject and wait for the weekly
  probe (or Verify again): the link must turn `refused` and you get a push notice.

### 2.2 Azure link with Foundry (VX2, VX10; MS2, MS11)

- **Do:** create a Microsoft Azure link with the tenant and app (client) ids and your Foundry
  resource name, kinds `foundry`; add the federated credential from the snippet; Verify.
- **Expect:** `live`. `POST /api/v1/openai/responses` with your Azure OpenAI deployment name as
  `model` answers; so does `POST /api/v1/claude/messages` with a Claude deployment. Then a
  background response: `"background": true`, poll `GET /api/v1/openai/responses/<id>` until
  `completed`, then `DELETE` it.
- **Settles:** the `foundry` token scope `https://ai.azure.com/.default` (MS §16.1, unverified),
  and that Azure OpenAI's v1 API accepts background responses with `store: true`.

### 2.3 Anthropic and OpenAI workload links (VX2; AN6, OA6)

- **Needs:** each vendor's workload identity federation enabled for the operator (D26, D29), then
  the `anthropic_wif` or `openai_wif` flag.
- **Do:** create the link, register DBA's issuer and the link's exact subject at the vendor,
  Verify; call `/claude/messages` or `/openai/responses` (OpenAI: once in the background too).
- **Expect:** as 2.1, including the refused probe for a widened rule.

### 2.4 GitHub Actions without a stored secret (VX5, VX12; GH3, GH5)

- **Do:** create a trust policy for a test repository (`POST /api/v1/workload/trust-policies`
  with `kind: "github"`, a `match` on its `repository_id`, `repository_owner_id` and `ref`,
  `aud: ["hashbin.org"]` and a hashbin grant, as in `src/provenance.test.js`), then in a workflow with
  `permissions: id-token: write` run `curtcox/dba-actions/setup-dba` with that `policy` and call
  `POST /api/v1/provenance` with `{"site":"hashbin.org","content":{"sha256":"…"}}` using the
  credential (`dba` CLI, DPoP).
- **Expect:** a `github.actions` statement with `asserted_by: "workload"` whose `repository`,
  `sha` and `run_id` match the run; `verifyProvenance` accepts it. Re-running the exchange with
  the same OIDC token is refused (`token_replayed`). Also try `bearer: "true"`.
- **Settles:** the live `setup-dba` run (B17 "not yet run live") and GH5's Actions path.

### 2.5 Claude's Enterprise Managed Auth and the gateway (VX6, VX8; AN3, AN10)

- **Do:** register a test organization's EMA issuer (`PUT /api/v1/ema/issuer` from Claude's
  express setup, or `POST /api/v1/assertion-issuers`), connect Claude to
  `https://devicebasedauth.org/mcp/all`, and call one tool on each site.
- **Expect:** one consent covers hashbin, cronly and subetha; each call costs `gateway_call`; an
  ID-JAG from the issuer gets a 15-minute connector token without a consent screen.

## 3. Owner-only and later

These need operator registrations or the sibling repos first: GitHub App (D23), Microsoft
publisher verification (D32), Google OAuth verification and CASA (D35), Linked billing (D26),
listings in each vendor's directory, Teams and Chat apps, RISC streams, Copilot and Gemini
Enterprise agents, DBSC and digital IDs. Each vendor plan's live-check paragraph lists them:
[Anthropic §14](../../todo/anthropic_integration.md), [OpenAI §15](../../todo/openai_integration.md),
[Microsoft §18](../../todo/microsoft_integration.md), [Google §19](../../todo/google_integration.md).
