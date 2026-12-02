# Looker Studio community connector (`packages/looker-studio`)

Google Looker Studio (Data Studio) community connector for reporting on:

- **DBA spend and transactions** (`https://devicebasedauth.org/api/v1/transactions`)
- **Cronly recent runs** (`https://cronly.org/api/v1/runs`)
- **Subetha topic statistics** (`https://subetha.us/v1/topics`)

Status: `B17 VX8` / `B16 GO9` ([todo/google_integration.md](../../todo/google_integration.md) §12.2).
Verified locally under a Looker Studio/OAuth2 shim (`packages/looker-studio/connector.test.js`); live
Apps Script deployment and Looker Studio gallery publication are separate owner steps.

## Setup

1. Create a new Google Apps Script project and copy `appsscript.json` and `connector.js` into it.
   Note its Script ID from **Project Settings**.
2. On the DBA dashboard, open **Registered clients** (`/app.html#clients`), pick the **Looker Studio
   community connector** preset (`looker-studio`), enter your redirect URL
   `https://script.google.com/macros/d/<scriptId>/usercallback`, and choose `https://devicebasedauth.org/mcp/all`
   as the resource.
3. Copy the returned `client_id` and `client_secret` into your Apps Script project's **Script
   Properties** as `DBA_CLIENT_ID` and `DBA_CLIENT_SECRET`. Never commit or hardcode them.
4. Deploy as a **Head deployment** (or versioned deployment) and open the Deployment ID in Looker
   Studio under **Connect to data → Build your own**.
