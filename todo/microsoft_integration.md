# Microsoft 365, Teams, SharePoint, Copilot and Azure in composite solutions — plan

STATUS B15; decisions D30 and D32 (prices: D37). It spans DBA, `hashbin.org`, `cronly` and
`subetha`, checked out side by side; each sibling records its part in its own STATUS or PLAN.
Microsoft is both a **data platform** (as GitHub, [github_integration.md](github_integration.md):
an operator app, grants, a proxy, events, identity) and an **AI client and model host** (as
[anthropic_integration.md](anthropic_integration.md) and
[openai_integration.md](openai_integration.md): connectors, a plugin build, workload links, the
broker), so it reuses their pieces (§5). [google_integration.md](google_integration.md) (B16)
mirrors this plan section by section.

**Shared pieces** are designed in [vendor_integrations.md](vendor_integrations.md) (B17, D36),
which wins where the two differ; the §5 table names the combined ID for each shared row. The
owner's live checks are in [docs/ops/live-checks.md](../docs/ops/live-checks.md).

Microsoft product facts were last checked on 2026-11-29 (Microsoft Learn, the Microsoft 365
developer blog, Tech Community, Message Center); many are **preview** (β) or **unverified**
(marked). Re-check one before relying on it; §4.11 lists what Microsoft retired.

## 1. Goal

Someone with a Microsoft account — a work or school account in an Entra ID tenant, or a personal
Microsoft account (Outlook.com, OneDrive) — should be able to build one solution out of Microsoft
365, Azure and the four sites without pasting long-lived secrets anywhere, with one consent per
solution (plus their tenant admin's, where Microsoft requires it), one place to see and revoke
everything, and spend bounded by DBA grants. Typical solutions:

1. **Copilot, Teams and Office use the sites.** A Microsoft 365 Copilot declarative agent, a
   Copilot Studio agent, a Teams app, a Power Automate flow, an Outlook/Word/Excel add-in or a
   SharePoint web part publishes to hashbin, schedules with cronly, notifies through subetha and
   reads DBA balances.
2. **The sites act on Microsoft 365.** A cronly job sends mail, adds a calendar event, appends an
   Excel row, adds a list item or a Planner task; subetha delivers a topic to a Teams chat or
   channel or an Outlook mailbox; hashbin imports from and publishes back to OneDrive/SharePoint.
3. **Microsoft 365 events trigger work.** New mail, a changed file or list item, a Teams message,
   a group membership change becomes a signed site event that subetha delivers and cronly reacts
   to.
4. **Microsoft identity counts.** An Entra user or personal account links to a DBA account; grants
   and gates may require membership of a tenant, a group or an app role; leaving the organization
   revokes what depended on it; DBA device approvals can serve as an MFA method inside Entra.
5. **Azure workloads use the sites without secrets** (managed identities, Functions, Logic Apps,
   Entra agent identities), and the sites reach the user's tenant and Azure subscription without
   holding a secret.
6. **Sites call models in Microsoft Foundry** (Claude and Azure OpenAI deployments), billed to the
   user's own Azure subscription.
7. **Office documents and SharePoint pages get more capabilities**: published on hashbin with
   provenance, kept alive by cronly, and hashbin pages shown back inside Teams and SharePoint.

## 2. Owner decisions (D30)

| Question | Choice |
|----------|--------|
| Who holds Microsoft Graph access | **Both routes.** (a) One operator-owned multi-tenant Entra app run by DBA (as the GitHub App, D21): users or admins consent, DBA alone holds tokens and mints or proxies under ordinary DBA grants; no sibling holds a Microsoft secret. (b) **Tenant apps**: a tenant admin registers their own app whose federated identity credential trusts DBA's workload issuer, so DBA gets app-only tokens in that tenant with no secret anywhere — for tenants that refuse third-party multi-tenant apps or want app-only least privilege (`Sites.Selected`). |
| Accounts | **Work/school and personal.** Mail, calendar and OneDrive work for both; Teams, SharePoint, groups, Copilot and Planner are work-only (Microsoft's limits, §4.2). |
| Surfaces | **All four phased now**: Microsoft 365 Copilot and Copilot Studio; a Teams app; Power Platform connectors; Office add-ins and SharePoint web parts. |
| Azure | **A Foundry adapter on the shared broker** (Claude and Azure OpenAI in the user's own subscription through an "Azure link"), Graph events also via Event Grid. |
| Money | **Stripe only** (prepaid µ$ balances, unchanged); a free, list-only Microsoft Marketplace listing for discovery. |
| Identity | **A linked identity on the DBA hub**, as GitHub (D21), Claude (D24) and ChatGPT (D27) are. Sign-in to DBA itself stays Clerk/DBA; Clerk's Microsoft sign-in is a sign-in method, not a link. |

## 3. Where it stands

Built pieces have not run against real Microsoft services. Flags: `microsoft_operator_app` (MS1
and everything on it; needs publisher verification, D32), `entra_workloads` (MS10; needs the
operator app's API registration), `entra_directory` (Entra group sync on MS2 links),
`entra_flexible_fic` (preview, not offered). Azure links (MS2) need no registration.

| ID | State | Left |
|----|-------|------|
| MS1 | Built: operator Entra app adapter on the shared `ProviderDO`, `graph.microsoft.com` audience, `work`/`personal` accounts, `POST /api/v1/microsoft/token`, grant-enforcing `/api/v1/microsoft/proxy/*path`, `test-utils/fakes/graph.js` | Registration and publisher verification (D32); live check |
| MS2 | Built: RS256 workload key, Azure links (`graph`, `foundry`, `management`), daily Entra group sync (`PUT /api/v1/microsoft/directory/<link>`) | Live checks (live-checks §2.2, §2.2a) |
| MS3 | Partly: Entra sign-in link (`POST /api/v1/identities/link`), `require.entra`, `group` gates | Graph membership adapter on the operator app (§12.2); live check of the sign-in |
| MS4 | Built: Graph change-notification routes (`/api/v1/microsoft/routes`) with lifecycle, renewal and delta catch-up; `event_grid` destination; subetha `azure` ingest | Live checks, including a real Event Grid partner topic |
| MS5 | Built: cronly `microsoft` actions; subetha `as_me` Outlook mail | Live check |
| MS6 | Partly: subetha Teams `webhook` (Workflows) mode and `as_me` channel posts | Teams app, activity feed and bot spike (§11.2); store listing (D32) |
| MS7 | Mostly: confidential and registered clients, Entra SSO exchange, Microsoft 365 app package (declarative agent with all five shared skills, validated locally), Copilot connector Graph actions (`ms:copilot:connections`/`ms:copilot:items` + `src/providers/platform/copilot-connector.js` Entra ACL builders, §10.4) | Authenticated package validation, Agent 365 and Agent Store listing (D32); hashbin publish-hook wiring |
| MS8 | Built: Power Platform MCP connectors for the gateway, DBA and each site | Certification (D32); live flow |
| MS9 | Not started: Office add-in, SPFx web parts (§14) | All |
| MS10 | Built: Entra workload trust policies (behind `entra_workloads`), `dba workload token --source azure`, Foundry agent recipe | Live check |
| MS11 | Built: Foundry broker adapter (Claude, Azure OpenAI) on Azure links, `GET /api/v1/azure/usage` | Live check (§2.2) |
| MS12 | Partly: Entra External MFA provider (`/entra-mfa` discovery, RS256 + `x5c` JWKS, `id_token_hint` verification, `/api/v1/entra-mfa/complete` with `amr`/`acr` and `form_post`, behind `entra_external_mfa`, §12.4) | Tenant External MFA registration (D32) and live check; winget and Windows agent registry (§12.5) |
| MS13 | Partly: `POST /api/v1/microsoft/import` (drive item at its eTag, worksheet as CSV) with provenance; hashbin import sources, sync and publish back | Living workbooks (§15); live check |
| MS14 | Built: fakes, vectors and joined-stack proofs alongside each phase | The live checks above |

## 4. Microsoft capabilities considered

"Phase" points at §17. β = preview. "AN"/"OA" = shared with B13/B14.

### 4.1 Entra ID and identity

| Capability | Use | Phase |
|------------|-----|-------|
| Multi-tenant app registrations (`AzureADandPersonalMicrosoftAccount`; MSA apps limited to 30 permissions per resource, 200 total, 2 secrets) | The operator app (§6) | MS1 |
| **Default user consent is restricted** ("Let Microsoft manage your consent settings", rolled out 2025): users cannot consent to `Files/Sites.*.All`, `Mail*`, `Calendars*`, `Chat*`, `OnlineMeetings*`, shared contacts/tasks | Most Graph features need **admin consent** in work tenants; flows say so up front (§6.2) | MS1 |
| **Publisher verification** (needed for user consent to multi-tenant apps beyond sign-in; Partner One ID, DNS-verified domain, work-account registration) | D32 | MS1 |
| App instance property lock (default for new apps since June 2026), app management policies (tenants can block secrets, multi-tenant or consumer apps) | Operator app uses no secret (§6.1); tenant-app route for tenants blocking multi-tenant apps | MS1, MS2 |
| `*.Selected` permissions (`Sites.Selected`, `Lists/ListItems/Files.SelectedOperations.Selected`), grant per resource | Least-privilege tenant apps (§7) | MS2 |
| **Workload identity federation**: FICs on apps and user-assigned managed identities; exact case-sensitive `iss`+`sub`, one audience (`api://AzureADTokenExchange` recommended), 20 FICs per app/identity, **RS256 only officially supported**, issuer metadata public, first 100 JWKS keys; flexible (wildcard) FICs β and only for GitHub/GitLab/Terraform issuers | Tenant apps and Azure links trust DBA's workload issuer (§7) | MS2 |
| Refresh tokens 90 days (24 h for SPAs), rotate on use without revoking the old one | DBA stores delegated refresh tokens encrypted, server side only (§6.3) | MS1 |
| **Entra does not issue DPoP- or PoP-bound tokens for third-party resources**; token protection covers Microsoft resources only | Entra tokens stay inside DBA; device binding is DBA's (§6.3) | MS1 |
| Entra CIMD for MCP β (Entra as the authorization server) | Not used: DBA is the authorization server for the sites | — |
| **Entra Agent ID** (GA 2026-06; blueprints, per-agent identities, ≤ 250 per blueprint for app-only third-party platforms) and **Agent 365** (GA 2026-05-01, $15/user/month) | Agent identities as principals in Entra trust policies (§13.1); register the gateway as a BYO MCP server (§10.3) | MS10, MS7 |
| CAE (Microsoft resources only); **no SSF/CAEP/RISC transmitter or receiver documented** (unverified absence) | Offboarding uses Graph change notifications instead (§12.3) | MS3 |
| Conditional Access for workload identities (single-tenant only, Premium) | Documented for tenant apps; nothing to build | — |
| **External MFA** (GA 2026-03-24; OIDC implicit + `form_post`, RS256 with `x5c`, one `acr`/`amr`; does **not** satisfy authentication strengths) | DBA device approval as an Entra MFA method (§12.4) | MS12 |
| Entra Verified ID (did:web, OpenID4VCI draft 11, OID4VP) | Later: a Verified ID presentation as a DBA gate | later |
| Passkeys default in Entra (from 2026-09-01), passwordless MSAs, Windows Hello for Business as a standalone MFA factor | Nothing to build; DBA's own passkey and TPM paths stay | — |
| Entra External ID (CIAM) | Not used: DBA has its own sign-in | — |

### 4.2 Microsoft Graph and Microsoft 365 data

| Capability | Use | Phase |
|------------|-----|-------|
| Mail, calendar (`sendMail` 202; app-only mailbox scope through **Exchange RBAC for Applications**; ApplicationImpersonation removed 2025-03) | cronly actions, subetha Outlook transport (§9) | MS5 |
| Files: OneDrive and SharePoint drives (upload sessions: < 60 MiB chunks, multiples of 320 KiB, no `Authorization` on `uploadUrl`); format conversion `?format=pdf` | hashbin import/export (§15) | MS5, MS13 |
| SharePoint lists, Microsoft Lists; Planner basic plans (Premium plans live in Dataverse); To Do | cronly actions (§9) | MS5 |
| **Change notifications**: validation echo within 10 s, notifications acked within **3 s** (slow/drop marking otherwise), `clientState` ≤ 128 chars, lifecycle notifications, lifetimes from 45 min to ~30 days by resource (mail 7 days, files/lists ~29 days, Teams 3 days, directory ~29 days), rich notifications need an encryption certificate | Events (§8) | MS4 |
| Delta queries | Catch-up after `missed`/`subscriptionRemoved` (§8) | MS4 |
| Throttling (per app per tenant; 429 + `Retry-After`), JSON batching (≤ 20) | Proxy behaviour (§6.4) | MS1 |
| Event Grid delivery of Graph events (partner topics in the customer's Azure, ≤ 10 per tenant–app pair; CloudEvents); Event Hubs | Optional high-volume path (§8.3) | MS4 |
| Metered Teams APIs (`model=A/B`) | Billing ended 2025-08-25; nothing metered is used | — |
| Graph Data Connect | Not used (bulk analytics, Azure-side) | — |
| Personal accounts: mail, calendar, OneDrive work; **Teams, SharePoint, presence, meetings do not** | Feature table per account kind (§6.2) | MS1 |

### 4.3 Teams

| Capability | Use | Phase |
|------------|-----|-------|
| **Office 365 connectors / incoming webhooks disabled May 2026**; replacement is a Workflows (Power Automate) webhook URL accepting Adaptive Cards (no custom name/icon; MessageCard unreliable) | subetha's no-app Teams mode (§11.1) | MS6 |
| **App-only Graph cannot post channel or chat messages** (only `Teamwork.Migrate.All`, migration only); delegated `ChannelMessage.Send` works (work accounts) | subetha "as me" mode (§11.1) | MS6 |
| Bots: Bot Framework SDK archived (support ended 2025-12-31) → **Microsoft 365 Agents SDK / Teams SDK**; **no new multi-tenant Azure bots since 2025-07-31** (single-tenant or managed identity); a single-tenant bot serving other tenants is **unverified** | Teams app bot, behind a spike (§11.2) | MS6 |
| Activity feed notifications (`TeamsActivity.Send` application permission or RSC; app installed for the target) | Bot-free Teams delivery from the operator app (§11.1) | MS6 |
| Teams app manifest v1.30 (GA; v1.29 added MCP dynamic tools and Key Vault auth for MCP, v1.28 `agentSkills`), message extensions, tabs, Adaptive Cards and Universal Actions, proactive messages, RSC | The Teams app (§11.2) | MS6 |

### 4.4 Copilot extensibility

| Capability | Use | Phase |
|------------|-----|-------|
| **Declarative agents with MCP servers** (OAuth with DCR, OAuth static, Entra SSO, none; **DCR must return a client secret**; PKCE on; RFC 9728 + RFC 8414 metadata required; static redirect `https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect`; dynamic tool discovery; MCP Apps supported) | A Microsoft 365 build of the shared plugin source on the gateway (§10.1) | MS7 |
| **Copilot Studio MCP** (Streamable HTTP only; OAuth "dynamic discovery", "dynamic" or "manual" client id/secret; runs through Power Platform connectors, so tenant DLP applies) | Each site and the gateway addable (§10.2) | MS7 |
| Agents Toolkit (≥ 6.12), Work IQ Dev Tools β | Build tooling for the app package | MS7 |
| Agent 365 BYO MCP server β; **MCP server certification** β (Partner Center "Apps and Agents for M365 and Copilot"; verified publisher; Key Vault auth configuration) | Listing (D32) | MS7 |
| **Copilot connectors** (formerly Graph connectors; 5M items per connection) | Index a user's hashbin pages into their tenant's Copilot (§10.4) | MS7 |
| Copilot Credits (since 2025-09-01; agent action 5 credits); Claude models in Copilot and Copilot Studio (Anthropic a Microsoft subprocessor since 2026-01-07, EU/EFTA later) | Customer-side costs, documented; nothing billed by us | — |

### 4.5 Power Platform

| Capability | Use | Phase |
|------------|-----|-------|
| Custom connectors from OpenAPI, OAuth 2.0 generic provider, webhook triggers (`x-ms-trigger` with subscribe/unsubscribe operations, **unverified** this pass), MCP connectors (`x-ms-agentic-protocol: mcp-streamable-1.0`) | One connector per site plus the gateway (§13.2) | MS8 |
| Certified connectors (independent publisher program; MCP rules unverified) | D32 | MS8 |
| Logic Apps (same connector model), Dataverse (MCP server) | Logic Apps reuse the connectors; Dataverse not used | MS8 |

### 4.6 Office add-ins and SharePoint

| Capability | Use | Phase |
|------------|-----|-------|
| Unified manifest (GA for Outlook, Word, Excel, PowerPoint since 2026-07-16, incl. Excel custom functions) | One add-in package (§14) | MS9 |
| Nested app authentication (Entra SSO; GA in Outlook, mixed status in Word/Excel/PowerPoint), Dialog API for third-party OAuth | Entra via NAA, DBA via its own flow (§14) | MS9 |
| SharePoint Framework web parts (version unverified), Embed web part | hashbin, cronly and subetha web parts (§14) | MS9 |
| Outlook actionable messages (Entra tokens required since 2026-06-08; provider registration) | Later: subetha emails with action buttons | later |
| SharePoint Embedded (Azure-billed containers) | Not used: hashbin is the store | — |

### 4.7 Azure

| Capability | Use | Phase |
|------------|-----|-------|
| **Microsoft Foundry**: Claude (GA 2026-06-29; Anthropic Messages API at `https://<res>.services.ai.azure.com/anthropic/v1/messages`; billed through an Azure Marketplace subscription, not CSP or credit-only), Azure OpenAI; keyless with scope `https://ai.azure.com/.default` and the Cognitive Services User role | Foundry adapter on the broker (§16) | MS11 |
| Foundry Agent Service MCP (custom OAuth passthrough to any compliant server, same tenant as the project) | Foundry agents use the gateway with a connector token (§13.3) | MS10 |
| Managed identities, Functions (Flex Consumption; Linux Consumption retires 2028-09-30), Logic Apps | Azure workloads use the sites (§13.1) | MS10 |
| Cost Management API (a reader role on the link's scope) | Azure spend in the joined view (§16.3) | MS11 |
| API Management MCP | Not needed (the sites serve MCP) | — |
| **Azure Communication Services Email/SMS retire 2028-09-30** | Not used; subetha keeps its providers | — |
| Azure Bot Service resource (needed for a Teams bot) | Operator registration (D32) | MS6 |

### 4.8 Windows and devices

| Capability | Use | Phase |
|------------|-----|-------|
| TPM 2.0 attestation | Exists (S13) | — |
| Windows On-device Agent Registry for MCP (prerelease on Learn; GA unverified) | Register `dba mcp` so Windows agents get DPoP-bound access (§12.5) | MS12 |
| winget | Distribute the `dba` CLI | MS12 |
| Intune compliance via Graph (`DeviceManagementManagedDevices.Read.All`, admin consent); compliance partners Android/iOS/macOS only; **no device-id or compliance claim in tokens** | Later: `require.intune_compliant` for a DBA device linked to an Entra device | later |

### 4.9 Commerce

Microsoft Marketplace (AppSource + Azure Marketplace merged 2025-09-25): publishing free, list-only
offers pay no fee; transactable SaaS needs fulfillment API v2 and an Entra SSO landing page.
**List-only** for discovery (D30). The Teams store requires **Publisher Attestation** (Microsoft
365 App Compliance, renewed yearly); Microsoft 365 Certification is optional (D32).

### 4.10 Not used

GitHub (Microsoft-owned) is B12. Loop has no public authoring API and Azure Fluid Relay retires
2027-02-02. Bookings and Viva offer nothing notable (unverified). Graph Data Connect, SharePoint
Embedded, Entra External ID, API Management MCP and ACS are covered above as not used.

### 4.11 Retired or ending (do not build on)

Office 365 connectors in Teams (May 2026); EWS in Exchange Online (blocked from 2026-10-01, off
2027-04-01; Graph only); Bot Framework SDK (archived); new multi-tenant Azure bots (2025-07-31);
TeamsFx (2026-09); Microsoft SMS/voice MFA (2027-02-01); ACS Email/SMS (2028-09-30); Conditional
Access custom controls (2026-09-30); Azure AD B2C sales (2025-05-01); Fluid Relay (2027-02-02).

## 5. Shared with B12, B13 and B14

| Piece | Built in → combined ID | Microsoft adds |
|-------|----------|----------------|
| Operator app, audience, token handout and grant-enforcing proxy | GH1 (pattern) → VX3 | `graph.microsoft.com` audience, a `ProviderDO` per tenant (§6–7), on the provider-neutral data-platform core (token store, proxy checks, routes, event queue, renewals) shared with B16's GO1 |
| Authorization server for AI clients, connector records | AN1/OA1 → VX6 | **Confidential clients**: DCR that returns a client secret when asked (declarative agents), and manually registered clients (Copilot Studio manual, Teams Developer Portal, Power Platform); Microsoft redirects (§10.1) |
| Site MCP servers, annotations, gates on writes | AN2/OA2 → VX8 | Nothing new; Copilot Studio needs Streamable HTTP only |
| Gateway `/mcp/all`, plugin source, MCP Apps | AN3/AN4/OA3 → VX8 | A third build: a Microsoft 365 app package (§10.1) |
| Agent keys `dbag_` | AN5 → VX9 | Azure Key Vault/app settings guidance where a workload cannot use §13.1 |
| Workload issuer and provider links | AN6/OA6 → VX2 | `provider: "azure"`, **RS256 key** for the Entra audience, FIC limits (§7) |
| Broker core | AN7/OA7 → VX10 | Foundry adapter; an Azure link as a payer for `claude:*` and `openai:*` (§16) |
| Event routes (GitHub App webhook at DBA) and Standard Webhooks ingest (subetha) | GH4/AN9 → VX4 | Graph notifications at DBA (it owns the subscriptions); Event Grid CloudEvents through subetha's ingest (§8) |
| Identity links and `require.*` | GH2/GH7, AN10, OA10, B16 GO3 → VX7 | `require.entra` with groups and app roles, Entra group gate, External MFA (§12); B16's shared SSF receiver if Entra transmits (§12.3) |
| Workload trust policies | GH3 → VX5 | Entra-issued tokens from managed and agent identities (§13.1) |
| Provenance statements | GH5/AN11/OA11 → VX12 | OneDrive/SharePoint source kinds (§15) |
| Sensitive actions refused to agent browsers | OA10 → VX13 | Applies to Copilot and Copilot Studio browsing agents too |
| Fakes and vectors | AN12/OA12 → VX14 | Entra, Graph, Bot Connector, Foundry fakes (§18) |

## 6. The operator Entra app (MS1)

### 6.1 Registration (ops, D32)

- One app in the operator's tenant, `signInAudience: AzureADandPersonalMicrosoftAccount`,
  publisher-verified, redirect `https://devicebasedauth.org/microsoft/callback`, no client secret
  or certificate: **its credential is a FIC trusting DBA's workload issuer**
  (`sub` = `dba:operator:entra`, RS256, §7.1), so the Worker signs a client assertion and nothing
  long-lived exists to leak. Confirm before building that a FIC on a multi-tenant app works for
  token requests against customer tenants (expected; unverified); fall back to a certificate in a
  Worker secret, rotated as the GitHub App key is.
- **Permissions as a menu** (as GH1): delegated `openid profile offline_access User.Read`,
  `Mail.Send`, `Mail.Read`, `Calendars.ReadWrite`, `Files.ReadWrite`, `Sites.ReadWrite.All`,
  `ChannelMessage.Send`, `Chat.ReadWrite`, `Tasks.ReadWrite`, `GroupMember.Read.All`; application
  `TeamsActivity.Send`, `User.Read.All` (offboarding). DBA requests them **incrementally**: the
  consent screen asks only for what the grant being set up needs, and never uses more than the
  user's DBA grant allows.

### 6.2 Consent and account kinds

- "Connect Microsoft" on DBA runs authorization code + PKCE against `/common`, checks `iss` per
  tenant (`https://login.microsoftonline.com/<tid>/v2.0`), stores `{ tid, oid, upn, kind:
  "work" | "personal" }` (personal accounts have the fixed consumer `tid`).
- When a permission needs admin consent in that tenant (most mail, files and chat scopes under the
  default policy, §4.1), DBA says so before redirecting and offers: send the admin-consent link
  (`/adminconsent`) to the admin; or use a tenant app (§7). Admin consent is recorded per tenant in
  `ProviderDO`.
- The UI shows per account kind what works (§4.2) and hides Teams/SharePoint features for personal
  accounts.

### 6.3 Tokens

Delegated refresh tokens are encrypted in `ProviderDO` (per-account key, as cronly's job secrets),
never returned or logged. Entra tokens are bearer tokens and never leave DBA except under §6.4
handout; DBA's own DPoP-bound credentials remain what devices, jobs and agents hold. Revoking the
DBA grant deletes the refresh token; DBA also calls `revokeSignInSessions` only when the user asks
(it affects all their apps).

### 6.4 Grants, handout and proxy

First-party audience `graph.microsoft.com` (enforced by DBA, like `github.com`):

| DBA action | Graph permission | Resources |
|------------|------------------|-----------|
| `ms:mail:send` / `:read` | Mail.Send / Mail.Read | `mailbox:me`, `mailbox:<upn>` (tenant app with Exchange RBAC) |
| `ms:calendar:read` / `:write` | Calendars.* | `calendar:me` |
| `ms:files:read` / `:write` | Files.* / Sites.* | `drive:<id>`, `drive:<id>/path:<glob>`, `site:<id>` |
| `ms:lists:read` / `:write` | Sites.* / Lists.SelectedOperations.Selected | `list:<site id>/<list id>` |
| `ms:tasks:write` | Tasks.ReadWrite | `plan:<id>`, `todo:me` |
| `ms:teams:send` | ChannelMessage.Send / Chat.ReadWrite (delegated) | `channel:<team id>/<channel id>`, `chat:<id>` |
| `ms:teams:notify` | TeamsActivity.Send | `user:<oid>`, `team:<id>` |
| `ms:directory:read` | User.Read.All / GroupMember.Read.All | `group:<id>` |
| `ms:excel:write` | Files.ReadWrite | `drive:<id>/item:<id>/table:<name>` |

Resources always use ids (drive, item, site, list, team ids), names are display only. As in GH1
§6.2, **token handout** (`POST /api/v1/microsoft/token`) returns a delegated access token only for
grants without path, table or item resources (an Entra token cannot be narrowed below scopes);
the **proxy** (`ANY /api/v1/microsoft/proxy/v1.0/...`, plus `$batch` with each sub-request checked)
enforces everything else and is the default. The proxy honours `Retry-After`, refuses with 429
`microsoft_throttled` instead of looping, never forwards `Authorization` to upload-session URLs,
and passes Graph errors as `{ error, code: "microsoft_<status>", microsoft: { code, message } }`.
Both are billable (D37 `provider_token`, `provider_proxy`).

## 7. Tenant apps and Azure links (MS2)

### 7.1 Workload issuer for Entra

AN6's issuer `https://devicebasedauth.org/workload` gains an **RS256 key** (own `kid`) used only for
`aud` = `api://AzureADTokenExchange` (Entra officially supports only RS256 federated issuers). This
audience is Entra's and never used for another provider, keeping B14's per-provider rule. `sub` is
DBA-generated (`dba:acct:<account>:link:<link id>`), lifetime ≤ 5 min, unique `jti`; the JWKS
stays well under 100 keys.

### 7.2 Links

A provider link `{ provider: "azure", tid, client_id (app or user-assigned managed identity),
kind: "graph" | "foundry" | "both", subscription and resource (Foundry), allowed operations,
monthly cap }`:

1. On DBA the user (a tenant admin for Graph) creates the link; DBA shows the issuer, audience and
   exact subject, plus a ready `az` command and a Bicep/ARM snippet.
2. In Entra they add the FIC to an app registration they own (or a user-assigned managed identity
   for Foundry), then grant only what the link needs: `Sites.Selected` plus per-site grants,
   `Files/Lists.SelectedOperations.Selected`, `Mail.Send` scoped by Exchange RBAC for Applications
   to named mailboxes, `TeamsActivity.Send`; for Foundry, the Cognitive Services User role on one
   Foundry resource.
3. DBA verifies by exchanging a token (`client_credentials` with `client_assertion`; a new FIC
   fails with `AADSTS70021` for minutes, so DBA retries for up to 15 minutes) and calling a
   harmless endpoint (Graph `/organization` or the Foundry deployments list). The **negative probe**
   (B14) runs at creation; since Entra matches custom issuers exactly, it is repeated only if
   Microsoft enables flexible FICs for custom issuers.
4. Siblings ask DBA (J2 service token) for a link access token, which DBA mints, exchanges, caches
   for its lifetime and returns only for operations the link allows; siblings never see the
   workload JWT. Graph calls on a link still go through the §6.4 proxy so DBA grants apply.

Limits: 20 FICs per app, so one tenant app serves at most 20 DBA links (documented; use one app
per purpose). Tenants that block FICs by policy cannot use this route.

## 8. Microsoft 365 events (MS4)

### 8.1 Graph change notifications at DBA

DBA owns the subscriptions (it holds the tokens), so notifications land at DBA, as GitHub's App
webhook does:

- **Microsoft event routes** (dashboard, API `POST /api/v1/microsoft/routes`): a resource (mailbox
  folder, drive or folder, list, team channel, chat, group membership), change types, filters, and
  destinations (subetha topic, cronly trigger, signed webhook), as GH4 routes.
- `POST /api/v1/microsoft/notifications` (PUBLIC): answers the validation request (echo the
  decoded `validationToken`, `text/plain`) within 10 s and every notification within **3 s**: it
  checks `clientState` (random per subscription, 128 chars) and the subscription id, writes the
  notification to the route's `ProviderDO` queue and returns 202. Processing happens from the DO
  alarm: fetch the changed item through the proxy with the route owner's grant, trim it to a J7
  site event (`microsoft.mail.received`, `microsoft.file.updated`, `microsoft.list.item.changed`,
  `microsoft.teams.message.created`, `microsoft.group.member.removed`, …, ≤ 2 KiB summary) and
  deliver. Basic notifications only (no encryption certificate); rich notifications later.
- Lifecycle: `POST /api/v1/microsoft/lifecycle` handles `reauthorizationRequired` (PATCH
  expiration), `subscriptionRemoved` and `missed` (recreate, then a **delta query** catch-up). The
  hourly cron renews subscriptions at two-thirds of their resource's maximum lifetime.
- Every route has a subscription, so there are no unrouted notifications to pay for (unlike GH4).

### 8.2 Triggers

cronly is triggered as in GH4 §8.3 (DBA-signed request, `cronly:run`). subetha publishes with the
J7 events service credential.

### 8.3 Event Grid

For high-volume tenants, a Graph subscription may deliver to an Event Grid partner topic in the
customer's own Azure (they pay Event Grid); an Event Grid webhook subscription then posts
CloudEvents to subetha's provider-neutral ingest (`/v1/ingest/azure/<id>`, AN9), which handles
Event Grid's validation handshake and republishes thin events.

As built: a route with `destination: { kind: "event_grid", azure_subscription_id,
resource_group, partner_topic, location }` (DBA renews the subscription; Graph delivers to Event
Grid), and subetha's `azure` ingest source (secret as the `x-ingest-secret` delivery header or
`?code=`; both handshakes; batches of up to 100). Event Hubs is not built.

## 9. The sites acting on Microsoft 365 (MS5)

All calls go through the §6.4 proxy with the caller's DBA grant.

- **cronly**: a typed `microsoft` action (beside `http`, `javascript`, `github`, `ai`):
  `send_mail`, `create_event`, `append_excel_row`, `add_list_item`, `update_list_item`,
  `create_planner_task`, `create_todo`, `upload_file`, `post_teams_message` (delegated),
  `notify_teams` (activity feed), `graph` (allow-listed request). It uses the job's delegated DBA
  credential (J6) and fails with "needs approval" or "needs admin consent" states.
- **subetha**: an `outlook` transport (send as the user or a link mailbox, for organizations that
  require mail from their own domain) and the `teams` transport (§11.1).
- **hashbin**: import and publish back (§15).

## 10. Copilot (MS7)

### 10.1 Declarative agents

- **Authorization server (AN1 addition).** DCR accepts `token_endpoint_auth_method:
  client_secret_post | client_secret_basic` and returns a `client_secret` (stored hashed, shown
  once, rotatable, revocable from the connector record); public `dbamcp_` clients stay for others.
  Declarative agents require a secret from DCR, and the Teams Developer Portal and Copilot Studio
  "manual" mode need a client registered by hand: a **Clients** page on DBA lets a user register
  one (redirects from an allow-list including `https://teams.microsoft.com/api/platform/v1.0/
  oAuthRedirect`; Power Platform's `https://global.consent.azure-apim.net/redirect/…`, unverified).
- **App package** built from the shared plugin source (AN4/OA3): manifest v1.30 with a declarative
  agent, an MCP action on the gateway (dynamic tools, OAuth with DCR), instructions and
  `agent_skills` (declarative-agent schema 1.9) generated from the same `SKILL.md` files, and the same MCP Apps (balance, quote,
  run timeline, preview). A test fails when this build drifts.
- **Entra SSO auto-connect.** DBA's operator app exposes an API (`api://devicebasedauth.org`);
  an agent configured for Entra SSO sends an Entra access token for it. DBA accepts it at the token
  endpoint as an RFC 8693 token exchange **only** for an account that has linked that `tid`+`oid`
  (§12.1) and already holds a connector record for that client; no account or grant is created
  from it. Tokens from this path last 15 minutes (as EMA, AN10).

### 10.2 Copilot Studio

Each site's MCP server and the gateway are added with "dynamic discovery" (DCR); manual mode
uses a registered client. The guide covers tenant DLP connector policies and the Copilot Credits
an agent action costs the customer.

### 10.3 Agent 365 and listing

Register the gateway as a BYO MCP server in Agent 365 (β) and submit for MCP server certification
(β, D32) once AN3 is live; the listing has no in-product sales (top-ups link to the sites, as OA3).

### 10.4 Copilot connector for hashbin

A tenant admin may let the operator app (`ExternalConnection.ReadWrite.OwnedBy`,
`ExternalItem.ReadWrite.OwnedBy`, admin consent) index chosen hashbin aliases into the tenant's
Copilot, with ACLs mapped to Entra users/groups; updates follow hashbin publishes. Priced per
indexed item (D37).

## 11. Teams (MS6)

### 11.1 subetha `teams` transport

One transport, four modes, chosen per endpoint:

| Mode | How | Accounts | Notes |
|------|-----|----------|-------|
| `workflow` | A Workflows webhook URL the user creates in Teams | work | No app or consent; Adaptive Card envelope; URL stored write-only; outbound only |
| `feed` | Activity feed via the operator app (`TeamsActivity.Send`) | work | Needs the DBA Teams app installed for the target; short text and a deep link |
| `as_me` | `ChannelMessage.Send`/`Chat.ReadWrite` through the proxy with the user's grant | work | Posts as the user; mentions neutralised unless allowed |
| `bot` | The Teams app's bot (§11.2) | work | Proactive messages, cards, inbound channel messages → topic |

Cards are Adaptive Cards only. Messages are escaped; Teams terms forbid using it "as a log file",
so the transport rate-limits per channel and suggests digests.

### 11.2 Teams app

One Teams app (unified manifest) from the shared source: the declarative agent (§10.1), a
personal tab with the joined view, a channel tab showing a hashbin page or a cronly dashboard, a
search message extension (find hashbin pages, cronly jobs), and a bot built on the Teams SDK running
on subetha's Worker. **Spike first**: new bots must be single-tenant or managed identity; confirm a
single-tenant bot registration serves other tenants through the store before building the bot. If
not, ship the app without a bot (feed, workflow and as-me modes cover delivery). Card buttons that
approve anything only open devicebasedauth.org (B13 §7.3 rule); gates are never answered in Teams.

## 12. Microsoft identity on DBA (MS3, MS12)

### 12.1 Linking (MS3)

"Link Microsoft" (§6.2 flow with `openid profile`) stores `{ tid, oid, kind, upn }`; `oid`+`tid`
is the identity, UPN and email are display only. One Microsoft identity links to at most one DBA
account; relinking needs an unlink and notifies both. Enabling Clerk's Microsoft sign-in on DBA,
hashbin, cronly and subetha is a sign-in method only; after it DBA offers "Link this account".
The joined view gains `microsoft: { kind, tid, upn }`, readable by siblings with
`dba:identity:read` (GH2).

### 12.2 In grants and gates

- `require.entra: { tid, group_id?, app_role? }`: holds while the linked identity is in the
  tenant (and group or role), checked online and by periodic confirmation (B7 `confirm`) from a
  membership cache in `RosterDO`. Same form as `require.github` and `require.google`
  (an organization id, optionally narrowed by ids); joins them, `require.claude_org` and
  `require.openai_org` in the spec, vectors and three verifiers.
- **Entra group gate** (B7 kind `group`, VX7): "any n members of group X approve", approvers
  answering on DBA with their linked identity, as GH7's team gate.

### 12.3 Offboarding

Without SSF/CAEP from Entra, a group- or tenant-scoped requirement creates Graph subscriptions on
the group's members and on the user (`accountEnabled`, deletion) through the operator app or a
tenant link; a removal or disablement revokes or un-confirms dependent credentials and notifies
the chosen subetha topic. Admin consent for `GroupMember.Read.All`/`User.Read.All` is a
prerequisite, stated in the setup. If Entra ever transmits SSF/CAEP events, they go to the shared
SSF receiver (B16 §13.3) and these subscriptions become the fallback.

As built ([group_gate.md](group_gate.md) G6): a daily Entra group sync on a tenant's Azure `graph`
link (`PUT /api/v1/microsoft/directory/<link>`, flag `entra_directory`) feeds the tenant's roster
with `GroupMember.Read.All` (application), so leaving a group or a disabled account offboards
within a day. The subscriptions above, for faster removal, are not built.

### 12.4 DBA as an Entra External MFA provider (MS12)

A tenant admin adds DBA as an External MFA method: DBA receives Entra's `id_token_hint`, shows the
user a DBA device approval (the ordinary gate flow on their enrolled device, number matching), and
returns an `id_token` with `amr: ["hwk"]` (or `pop`) and `acr: "possessionorinherence"`, signed by a
**dedicated issuer** `https://devicebasedauth.org/entra-mfa` (RS256 with `x5c`, separate keys, as
§7.1's reasoning). Each tenant admin-consents the operator app. Documented limit: it does not
satisfy Conditional Access authentication strengths, so it is not phishing-resistant MFA in Entra's
terms.

### 12.5 Windows (MS12)

The `dba` CLI ships through winget; `dba mcp` registers with the Windows On-device Agent Registry
when that is generally available, so Windows agents reach the sites with the TPM-held device key
(S13), the strongest path, as the MCPB extension is for Claude Desktop.

## 13. Workloads, agents and Power Platform (MS8, MS10)

### 13.1 Azure workloads → the four sites (Entra trust policies)

GH3's trust policies gain an `entra` kind: the workload sends an Entra access token for DBA's
operator app API (`api://devicebasedauth.org`, app role `Workload.Exchange`, which the tenant admin
assigns to their managed identity, service principal or agent identity) plus an ephemeral P-256
key; DBA checks issuer per tenant, `aud`, `tid`, `oid` (by id), `azp`, the app role and `xms_*`
claims as configured, and issues a workload credential (`wl: { entra: { tid, oid, kind } }`) bound
to the ephemeral key. Functions, Logic Apps (managed connector "HTTP with Microsoft Entra ID"),
Container Apps, AKS and Agent 365 agents use it; `setup-dba` gains an Azure Pipelines task later.

### 13.2 Power Platform

Custom connectors per site generated from each OpenAPI (§4.5), OAuth through DBA as a registered
confidential client, webhook triggers implemented as subetha webhook subscriptions (subscribe =
create subscription, unsubscribe = delete), an MCP connector for the gateway, and a certified
connector submission (D32). Logic Apps use the same connectors.

### 13.3 Foundry agents

Foundry Agent Service sessions add the gateway as an MCP tool with custom OAuth (DBA as a
confidential client); self-hosted Foundry workers hold a device key (AN5 §8.3).

## 14. Office add-ins and SharePoint web parts (MS9)

- **One add-in** (unified manifest, hosted at `office.devicebasedauth.org`): Word/PowerPoint
  "Publish to hashbin" (the open document via Office.js, with provenance §15); Outlook "Notify
  through subetha", "Follow up with cronly" (a job from the message, with the item id and no body
  unless chosen); Excel custom functions `DBA.BALANCE()`, `CRONLY.NEXTRUN(job)`,
  `HASHBIN.URL(alias)` and "publish this range". DBA credentials come from the DBA frame/SDK
  (device key in the add-in's own origin, DPoP); Microsoft data, when needed, through NAA tokens
  for the operator app. Third-party sign-in uses the Dialog API.
- **SharePoint web parts** (SPFx): a hashbin page embed, a cronly status board and a subetha live
  topic. They run on the tenant's `*.sharepoint.com` origin, which every web part in that tenant
  shares, so the DBA frame treats it as a **shared origin** (warning on approval, as `github.io`);
  recommended grants are read-only.
- Store submissions (D32): the add-in in Microsoft Marketplace; SPFx as a package for tenant app
  catalogs.

## 15. Documents and pages (MS13)

- **Import** from OneDrive/SharePoint at a fixed version (item id + `eTag`/version id, never a
  moving path): the file as-is, or Graph's conversion (`?format=pdf`, HTML where offered).
  `hashbin publish --from-microsoft <share link or path>`, an MCP tool and the add-in all use the
  proxy with the user's grant. Provenance: source kind (`microsoft.onedrive`,
  `microsoft.sharepoint`, `microsoft.word|excel|powerpoint`), drive/item ids, version, "made in
  Microsoft 365", publishing account, hash and DBA's signed statement (shared with GH5/AN11).
- **Keep in sync**: a `microsoft.file.updated` route (§8) re-imports and republishes under the same
  alias, notifying subscribers through subetha.
- **Living workbooks**: a cronly job reads an Excel table, renders it (optionally through the
  broker), and publishes a new version on a schedule.
- **Back into Microsoft 365**: publish a hashbin page to a SharePoint/OneDrive folder, show it in a
  Teams tab or SPFx embed. Copilot-made documents arrive as ordinary Office files.

## 16. Sites call Foundry models (MS11)

### 16.1 The adapter

An Azure link of kind `foundry` (§7.2) names the user's Foundry resource and deployments. The
shared broker core (AN7/OA7) gains a **Foundry adapter**:

- `claude:messages` with `billing` containing `link` and a `link` naming an Azure link sends the
  request to `https://<res>.services.ai.azure.com/anthropic/v1/messages` with the link's Entra token
  (scope `https://ai.azure.com/.default`), mapping the grant's `models` to the user's deployment
  names. Usage bills the user's Azure subscription (Claude through its Marketplace subscription).
- `openai:responses` does the same against the user's Azure OpenAI deployment.
- New `foundry:inference` (later) for other Foundry models.

Linked billing (AN7) and Anthropic or OpenAI links stay as they are; the grant's `billing` order
decides. A link to the user's Azure subscription is also their **compliance route**: data zone,
retention and contracts are theirs, which the consent page states.

### 16.2 Hygiene

As AN7/OA7: no prompt or output logged, site content as data, tools off unless granted, structured
outputs for actions. µ$ fallback uses the B13/B14 operator payers only if the grant lists
`balance`; there is no operator Foundry account in v1.

### 16.3 Spend

The Sites page gains a "Microsoft" row: links and consent status, this month's Graph proxy and
event spend, broker spend by payer, and, with a Cost Management Reader role on the link's
subscription, Azure's own month-to-date cost for the Foundry resource.

## 17. Order of work and IDs

| ID | Phase | Repos | Depends on |
|----|-------|-------|------------|
| MS1 | Operator Entra app (FIC credential), `ProviderDO`, consent and account kinds, `graph.microsoft.com` audience, handout and proxy (§6) | DBA | **D32** (publisher verification) |
| MS2 | RS256 workload key for Entra, Azure links (Graph and Foundry), verification (§7) | DBA | AN6 |
| MS3 | Identity linking, joined view, Clerk Microsoft sign-in, `require.entra`, group gate, offboarding (§12.1–12.3) | DBA, siblings show it | MS1, J3 |
| MS4 | Graph notifications, routes, lifecycle and delta catch-up; Event Grid via subetha ingest (§8) | DBA, subetha | MS1 or MS2, J7 |
| MS5 | cronly `microsoft` action, subetha `outlook` transport (§9) | cronly, subetha | MS1, J6 |
| MS6 | subetha `teams` transport (workflow, feed, as-me), Teams app, bot spike (§11) | subetha, DBA | MS1; D32 for store |
| MS7 | Confidential and registered clients on AN1; Microsoft 365 app package; Copilot Studio guide; Entra SSO exchange; Agent 365 and certification; Copilot connector (§10) | DBA, siblings | AN1–AN4, MS3 |
| MS8 | Power Platform and Logic Apps connectors, triggers, certification (§13.2) | DBA, siblings | MS7 clients; D32 |
| MS9 | Office add-in, SPFx web parts (§14) | DBA, hashbin, cronly, subetha | S16 frame, MS1 |
| MS10 | Entra trust policies for Azure workloads and agent identities; Foundry agents (§13.1, §13.3) | DBA | GH3 exchange |
| MS11 | Foundry adapter on the broker, Azure spend row (§16) | DBA | MS2, AN7/OA7 core |
| MS12 | External MFA provider; winget; Windows agent registry (§12.4–12.5) | DBA, CLI | MS1 |
| MS13 | OneDrive/SharePoint import, sync, living workbooks, publish back (§15) | hashbin | MS1, MS4 |
| MS14 | Fakes, vectors, local stack, live checks (§18) | DBA | alongside each phase |

Progress is recorded in STATUS B15 (and B17 for the shared pieces) and in each sibling's STATUS or
PLAN.md.

## 18. Testing and local development (MS14)

No test talks to Microsoft. `test-utils/` gains fakes for `login.microsoftonline.com` (auth code,
refresh with rotation, `/adminconsent`, client assertion and FIC exchange with exact matching and
the `AADSTS70021` delay, consumer tenant), Graph (the endpoints of §6.4/§9/§15, `$batch`,
429s, subscriptions with validation, lifecycle and delta), the Bot Connector, a Workflows webhook,
Event Grid validation and CloudEvents, and Foundry's Anthropic and OpenAI endpoints. Conformance
vectors: Entra workload JWTs (RS256), `require.entra`, `wl.entra`, External MFA id_tokens. The J9
local stack runs a fake declarative-agent client (DCR with secret, static redirect) and a fake
Copilot Studio client against every site. Live checks (owner, D32): a developer tenant with admin
and user consent paths, a personal account, a tenant app link, a Teams channel via each mode, a
declarative agent and a Copilot Studio agent, a Power Automate flow, the add-in, a Foundry
deployment, External MFA in a test tenant.

## 19. Cost and pricing (D37)

The operations are members of the D37 families ([vendor_integrations.md](vendor_integrations.md)
§6): `provider_token`, `provider_proxy` (`$batch` per sub-request), `provider_event`,
`provider_watch` and `provider_watch_event`, `link_token`, `workload_exchange`,
`identity_exchange` (Entra SSO), `broker_fee` for Foundry, `directory_sync`/`directory_fact`,
subetha `chat_delivery` and `ingest_delivery`, hashbin `import`; later `entra_mfa` and Copilot
connector items. Counts are in `OPERATIONS` and `src/cost-counts.test.js`. Graph and Bot Service's
Teams channel are free to call, so prices cover Workers, DO and R2; the operator's Azure Bot
resource and Microsoft registrations are fixed operator costs (L10 monitor).

## 20. Open decisions and later ideas

- **D32 — Microsoft registrations and terms** (ops/legal): the operator Entra tenant and app;
  Microsoft AI Cloud Partner Program enrolment and **publisher verification** (Partner One ID,
  DNS-verified domain); Microsoft 365 App Compliance **Publisher Attestation**; Teams store,
  Marketplace (list-only), add-in and Agent Store/Partner Center submissions; MCP server
  certification (β); the Azure Bot resource and the operator Azure subscription it needs; certified
  Power Platform connector; External MFA provider documentation; Terms/Privacy on all four sites for
  Microsoft identity links (tid, oid, UPN), encrypted delegated refresh tokens, membership caches,
  Graph content passing through the proxy, Copilot connector indexing and Microsoft as a
  subprocessor for Foundry calls (L11).
- **Preview and unverified exposure.** Single-tenant bots across tenants, FIC on a multi-tenant app
  for cross-tenant tokens, Agent 365 BYO MCP, MCP certification, Power Platform trigger details,
  Windows agent registry and NAA in Word/Excel/PowerPoint each sit behind a feature flag with a
  fallback (feed/workflow delivery, a certificate credential, plain Copilot Studio, local CLI).
- Later: rich (encrypted) Graph notifications; Outlook actionable messages from subetha;
  `require.intune_compliant` with an Entra-device link; Verified ID presentations as gates;
  Azure Pipelines and Azure DevOps OIDC in trust policies; answering DBA gates from Teams once a
  phishing-resistant path exists; Microsoft Marketplace transactable SaaS if customers ask to pay
  through their Microsoft invoice; sovereign clouds (GCC, 21Vianet) keyed by cloud like
  `github_host`.
