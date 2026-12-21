# devicebasedauth.org Chrome Extension (Manifest V3)

Manifest V3 browser extension for [devicebasedauth.org](https://devicebasedauth.org) (task B16 GO11 §15.3):

- **Publish this page or selection to hashbin.org** (context menu or toolbar popup).
- **Watch this page with cronly.org** (context menu or toolbar popup).
- **subetha.us notifications** (polled via `chrome.alarms` for a chosen topic).

`device-key.js` (the key, enrollment JWT, DPoP proofs and fetch) is a generated copy of [`packages/device-key/device-key.js`](../device-key/device-key.js), shared with the Office add-in and SPFx web parts. Edit that file and run `node scripts/sync-device-key.mjs` (`npm run docs:generate` also runs it); a test fails when a copy is stale.

## Security model

- Generates a **non-extractable ES256 (P-256) WebCrypto keypair** stored in IndexedDB inside the extension's own origin; the private key never leaves the extension.
- Signs every API call with RFC 9449 **DPoP** (`Authorization: DBA <credential>` + `DPoP: <proof>`).
- **Approvals always open `https://devicebasedauth.org`** in a regular browser tab — never inside the popup or on a third-party page.

## Load unpacked (development)

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select `packages/chrome-extension/`.
3. Open the extension popup and click **Enroll device on devicebasedauth.org**.

## Chrome Web Store permission justifications

- `contextMenus`: Adds "Publish page or selection to hashbin.org" and "Watch this page with cronly.org" to the right-click menu.
- `notifications`: Confirms publish/watch results and displays subetha.us topic alerts.
- `storage`: Stores the issued DBA credential and chosen subetha.us topic locally.
- `alarms`: Polls the configured subetha.us topic every 5 minutes and finishes pending device enrollments without keeping the service worker alive.
- `tabs`: Reads the active tab's URL and title when the user triggers Publish or Watch, and opens `https://devicebasedauth.org` for device enrollment approval.
- `host_permissions` (`devicebasedauth.org`, `hashbin.org`, `cronly.org`, `subetha.us`): Calls only the four DBA ecosystem APIs; no access to arbitrary web pages.
