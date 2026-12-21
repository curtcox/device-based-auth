// Worst-case counts for issuing a credential, kept apart from cost-policy.js, which adds the DPoP
// nonce challenge.

/**
 * A revoked device is never deleted: its key must not come back without a recent sign-in. Issue
 * prepays ten years of that record (~0.5 KB) beyond the 13 months every record gets, so the state
 * pays for itself (PRINCIPLES.md §4.1.4; owner decision 2026-12-15, docs/business/pricing.md
 * "Records kept without rent").
 */
const REVOKED_DEVICE_KB_MONTHS = 0.5 * (10 * 12 - 13);

// Enrollment approval: rate limit, registry, funds check, status allocation, store, enrollment
// get/put and its expiry alarm (8 DO requests); 13 months of device/credential/audit/ledger
// records; plus a prepaid revocation (worker request, account + shard DO requests, 5 rows,
// one status-list publish to R2), plus prepaid revocation webhooks (B1): a registry lookup per
// round, four delivery rounds to up to 8 audiences (signing ~2 ms each), three alarm wake-ups,
// and four outbox rewrites when every round fails (8 DO requests, 4 rows, 65 ms). Redeeming an
// enrollment token (B2) adds the token check and its use counter (1 DO request, 1 row).
// After 13 months compaction deletes what it wrote (credential, device, ledger, receipt and the
// issued and revoked audit rows: 6 rows), in an alarm wake-up that also rewrites its schedule
// (1 DO request, 1 row, 1 ms); worst case, one credential falls due per compaction run.
// Security notices (master plan §10): one encrypted Web Push to each of up to 5 subscribed
// browsers (ECDH, HKDF, AES-GCM; the VAPID signature is reused for hours), ~2 ms each, sent by
// the account's DO after it answers; whether to send rides on the balance row (no extra write).
// Completing a paid sign-up (B9) reads the account's sign-up instead of the enrollment get/put,
// and creates the account once tally shows its allowance funded: the profile is free (it
// replaces the enrollment rows) and loading the allowance writes the meter state (1 row).
// Recovering onto a new device with a recovery code is an issue given free (an empty balance must
// not lock the owner out); each costs one code, ten per sheet, and a sheet needs a recent sign-in.
// Recovering by gate is a gate request (charged as one, D13) plus such an issue, at most three an
// hour per account.
// An enrollment that presents a prior credential (its device key id, todo/device_principals.md
// DP1) reads that credential's status in its own account (1 DO request). Linking the device's
// home account as well is charged apart, as home_link (HOME_LINK_COUNT below).
// Named address lists a grant names (B10 N3) are looked up among the account's rows (reads only).
// A grant with require.subject (VX7) adds one read of the account's linked identities.
// Site-events consent (B11 J7) is an issue: its events.consent notices to at most three source
// sites ride the same prepaid webhook rounds as its one revocation audience (4 of the 8 counted),
// on enable, on change and on stop (each replaces the pending notice; at most one per site).
// Include recovery across a month boundary allocating a previously unused status shard.
export const ISSUE_COUNT = { workerRequests: 3, doRequests: 21, rowWrites: 28, cpuMs: 91, storageKBMonths: 6 * 13 + REVOKED_DEVICE_KB_MONTHS, r2ClassA: 1 };

/**
 * home_link, charged with `issue` when the device links its home account (link_home,
 * spec/home-links.md): checking the home rules and adding the held entry (2 DO requests, 1 row,
 * ~0.5 KB for 13 months), and later either the revocation telling the home account (1 DO request)
 * and deleting the entry, or the home account's compaction deleting it once expired (1 row; its
 * wake-up is the one the home account's own credentials already prepaid). Renewing or rotating a
 * linked credential rechecks the rules and notes its expiry (1 DO request, 1 row), within renew's
 * and issue's own counts.
 */
export const HOME_LINK_COUNT = { workerRequests: 0, doRequests: 3, rowWrites: 2, cpuMs: 1, storageKBMonths: 0.5 * 13, r2ClassA: 0 };

/**
 * change_request: asking the owner to approve one change (src/api/change-requests.js), prepaid to
 * its end. Asking: authentication, the registry or gate list, the account (3-4 DO requests); rows
 * are the change, its charge (balance, ledger, receipt), audit, compaction's schedule and a spending
 * limit's count. Gates contacted are charged apart, as gate. Deciding: a Worker request,
 * authentication, decide, claim, the change itself and finish (6 DO requests); rows are the change
 * three times, two audits, a new gate with its own audit, the notice's email and the gate request's
 * delete. An audience change charges audience for its own writes. Compaction later deletes the
 * ledger, receipt, audit and change rows. ~2 KB kept 13 months, and the change itself, at most
 * 10 KiB (a named list's new entries, CHANGE_LIMITS.listBytes), until 30 days after its 4 days at
 * the longest; two Web Push notices.
 */
export const CHANGE_REQUEST_COUNT = { workerRequests: 2, doRequests: 12, rowWrites: 30, cpuMs: 40, storageKBMonths: 2 * 13 + 13, r2ClassA: 0 };
