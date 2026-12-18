# Audit of the last unaudited principles (2026-12-16)

Task `^principles-audit`. The first audit (2026-12-09) left these rules of
[PRINCIPLES.md](https://github.com/curtcox/Tools-for-pages-with-state-in-URL-fragments/blob/main/PRINCIPLES.md)
unchecked. Each was read against the code on `main`.

| Rule | Result | Evidence |
|------|--------|----------|
| §3.1.3 Optional interoperation with GitHub, Google | Met | Vendor sign-ins, links, imports and routes sit behind provider flags (`src/providers/registry.js`); accounts need none of them (`src/signup.test.js`) |
| §3.3.1 Spec and conformance vectors for every protocol | Partly | Vectors added for webhook events, leaked-key notices and app manifests (`spec/vectors/`). What the service itself must do for its callers had specs but no suite: since met by the service conformance suite (`spec/service-conformance.md`, `^service-conformance`, 2026-12-18) |
| §4.1.3 Reserve the worst case before a paid action | Fixed | Vendor token, proxy, import, route, directory and Chat app calls only checked the balance, so calls running at once could all take effect and some then be refused. They now hold the money first (`src/providers/platform/hold.js`, `src/provider-holds.test.js`). Other charges are made in the transaction that does the work, or before it |
| §8.3.3 No credentials on an app's origin | Deviation, approved by the owner | The browser SDK keeps its key on the page's origin; the docs now send third-party apps to the frame |
| §9.3 Consent shows origins, actions, destinations, budgets | Fixed | Connecting an AI client said nothing about spending and had no limit: it now takes a monthly limit per site, says when there is none, names where what is read goes, and ticks no other site (`frontend/js/authorize.js`). The approval page says when a grant has no limit (`frontend/js/approve.js`) |
| §9.4 No automated linking or consent | Met | Approving needs the owner's session and a click on devicebasedauth.org; an already allowed client returns without a screen only for actions granted before (`only_if_granted`, `src/connectors.test.js`) |
| §10.2 Revocation is prompt and visible | Met | The service refuses a revoked credential at once; status lists publish it within 60 s (debounced 30 s, `src/durable-objects/status-list-do.js`) and are cached for 60 s (`src/api/status.js`), checked from outside by `rest.devices.revoke` (`spec/service-conformance.md`), webhooks follow within about a second (`spec/events.md` §5), and the dashboard shows it; connector tokens carry a status entry |
| §11 AI | Met | No page calls a model. The broker requires an output limit, holds the most an operator-paid call can cost, and stores no vendor key for it (`src/services/broker.js`, `broker-operator.js`); model output is passed through, never run |

Two things were checked and left alone. A provider link's token exchange happens before its charge,
but the token is released only after the charge succeeds. A daily directory sync reads the vendor
before it charges, because its price depends on how many facts changed; nothing is written unpaid.
