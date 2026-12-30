// Provider list prices as used by cronly (checked 2026-11-15/16) and hashbin's price-floor sheet
// (2026-10-24). Operation counts come from reading this repository's code; re-audit them when
// handlers change (docs/business/pricing.md).
import { CA_COUNTS } from './cost-policy-ca.js';
import { ISSUE_COUNT, HOME_LINK_COUNT, CHANGE_REQUEST_COUNT } from './cost-policy-issue.js';
import { SECRET_LINK_COUNTS } from './cost-policy-links.js';
import { withNonceChallenge } from './cost-policy-nonce.js';
import { SIGN_IN_COUNTS } from './cost-policy-sign-in.js';
import { VENDOR_COUNTS } from './cost-policy-vendor.js';

export const RATES = Object.freeze({
  workerRequest: 0.30, workerCpuMs: 0.02, doRequest: 0.15, rowWritten: 1, rowRead: 0.001,
  storageKBMonth: 0.2, r2ClassA: 4.5, r2ClassB: 0.36,
  // Amazon SES outbound email, $0.10 per 1,000 messages (AWS list price; D9).
  emailMessage: 100
});

export const COST_POLICY = Object.freeze({
  ...RATES, revenueKept: 0.92, minimumMargin: 1.5,
  newAccountDepositCapCents: 2000, projectionBrakeCents: 2500,
  // The most a year may lose to costs nobody paid for: docs/ops/loss-budget.md.
  lossBudgetCentsPerYear: 30000,
  // This service's own bills: its domain, about $11 a year. Shared ones are tally's.
  fixedMonthlyMicrodollars: 920000
});

/**
 * Worst-case resources per billable operation. Each entry lists the Worker requests,
 * Durable Object requests, rows written (including later pruning deletes), CPU ms,
 * KB-months of storage it prepays, and R2 writes.
 */
const COUNTED = {
  ...Object.fromEntries(Object.entries({ ...CA_COUNTS, ...SECRET_LINK_COUNTS, ...SIGN_IN_COUNTS }).map(([op, o]) => [op, withNonceChallenge(o)])),
  issue: withNonceChallenge(ISSUE_COUNT),
  home_link: HOME_LINK_COUNT,
  change_request: withNonceChallenge(CHANGE_REQUEST_COUNT),
  // location_handoff (api/location-handoffs.js), prepaid to its end. Opening: authentication with
  // the rate limit and the account (2 DO requests); rows are the slot, the charge (balance, ledger,
  // receipt), an audit and compaction's schedule. The phone's upload: a Worker request, one DO
  // request and the slot rewritten with up to 1 MiB, its JSON and token checked (~8 ms). Fetching:
  // authentication and the account, deleting the slot and an audit (an unfetched slot is pruned
  // instead, one delete). Compaction later deletes the ledger, receipt and both audits. Up to 1 MiB
  // kept a day (35 KB-months) and ~2 KB for 13 months. Polls while waiting are free, as a change
  // request's are, and not counted.
  location_handoff: withNonceChallenge({ workerRequests: 3, doRequests: 5, rowWrites: 13, cpuMs: 23, storageKBMonths: 35 + 2 * 13, r2ClassA: 0 }),
  // Credential status (auth, with the rate limit), credential status (renew), funds check, renew; later
  // compaction deletes its ledger, receipt and audit rows; month rollover archives its summary.
  renew: withNonceChallenge({ workerRequests: 1, doRequests: 5, rowWrites: 9, cpuMs: 10, storageKBMonths: 1 * 13, r2ClassA: 0 }),
  // Charges summed into the day's aggregate (decision, read, token, login) each count one more row:
  // the first of a kind on an account each day flushes yesterday's aggregate as a ledger row,
  // which is kept for good. Renew, decision, read, token and login also count a month summary
  // archive write; the other operations' existing ceilings cover their month-boundary paths.
  // API key check (with the rate limit), registry, charge on the audience's balance row, issuer check
  // with decision row + its pruning delete (decision rows are kept 90 days), plus, worst case,
  // two more rows: a usage counter row and its pruning delete (one decision per usage window),
  // or a new step-up request and its later delete (an approval's use deletes the request it
  // answers). A new step-up request also pushes a notice to up to 5 browsers (10 ms). A credential
  // with organisation requirements (VX7) adds one read of the account's membership cache. Relay
  // hops (B10 N5) add one read of the account's relay credentials and, for up to 4 hops, two
  // signature checks each (8 ms). DNS names are DoH subrequests (no DO); address webhooks are
  // charged as address_check.
  decision: { workerRequests: 1, doRequests: 6, rowWrites: 7, cpuMs: 23, storageKBMonths: 0.5 * 3, r2ClassA: 0 },
  // Authentication (which also checks the rate limit), charge (aggregated on the balance row), and
  // the read itself: at most two calls (a credential's decisions; an audience's usage).
  // These counts include archiving the previous month's summary on a month-boundary charge.
  // Joined read: authentication, account operation, three public deployment opt-in checks and three signed sibling subrequests (charged
  // by each sibling), balance + day/month rollovers, last-read and one bounded cache row.
  // Six KB-months covers summaries retained until the 30-day service expiry.
  // Site-event publish token (B11 J7), charged to the source site's owner: authentication with the
  // rate limit, the registry lookup, the caller's aggregate charge (balance + day/month rollovers),
  // and the consenting account's operation, which records the token's use at most once a day
  // (worst case one row) and signs one access token.
  event_token: withNonceChallenge({ workerRequests: 1, doRequests: 4, rowWrites: 4, cpuMs: 6, storageKBMonths: 0, r2ClassA: 0 }),
  // Site-event receipt (B11 J7), charged to the source site's owner: authentication with the rate
  // limit, the caller's aggregate charge (balance + day/month rollovers), a JWKS fetch on a cache
  // miss (counted as a request), one ES256 verification, the registry lookup and the consenting
  // account's operation, which rewrites its bounded joined row once.
  event_receipt: withNonceChallenge({ workerRequests: 2, doRequests: 4, rowWrites: 4, cpuMs: 8, storageKBMonths: 0, r2ClassA: 0 }),
  joined_read: withNonceChallenge({ workerRequests: 1, doRequests: 2, rowWrites: 5, cpuMs: 15, storageKBMonths: 6, r2ClassA: 0 }),
  // One app's scheduled governor: three filtered signed summaries, balance/index, credential
  // result, day/month rollovers, alarm, and a later insufficient-funds pause. Revocation's
  // status/outbox work is prepaid by issue, as for an owner revocation. Initial setup and the
  // first check are paid together at issuance; at most 32 app credentials are indexed.
  // Forty KB-months covers up to 3 KiB of extra app/monitor/index metadata retained for
  // 13 months, including UTF-8 names and the app claim duplicated in the signed JWS.
  app_budget_check: withNonceChallenge({ workerRequests: 1, doRequests: 2, rowWrites: 8, cpuMs: 30, storageKBMonths: 40, r2ClassA: 0 }),
  // A domain proof check has no data lookup: one bounded public fetch and one HMAC check replace it.
  read: withNonceChallenge({ workerRequests: 1, doRequests: 4, rowWrites: 3, cpuMs: 3, storageKBMonths: 0, r2ClassA: 0 }),
  // Credential status (auth, with the rate limit), registry, charge. An X.509 certificate (B3) costs the
  // same: no registry read, one DER build and signature well inside the CPU allowance.
  token: withNonceChallenge({ workerRequests: 1, doRequests: 4, rowWrites: 3, cpuMs: 5, storageKBMonths: 0, r2ClassA: 0 }),
  // Consent (session check with the rate limit, registry, code put, code alarm) + token (take
  // code, registry, charge). Rows: code put, code deleted (single-use on take), credential updated
  // with this site's session id (first sign-in to a site), balance, daily aggregate, month archive.
  // A sign-in network rule (B10) may name up to 8 address lists, read from the account's rows
  // (meta and up to 10 chunks each) and matched (up to 80,000 ranges, ~20 ms); its DNS names are
  // DoH subrequests (not billed). Also prepays up to 4 signing rounds (~8 ms) of this site's
  // sessions.revoked webhook when the device credential is revoked (spec/events.md §5b). A sign-in
  // a latency rule timed is login_timed (cost-policy-sign-in.js).
  login: withNonceChallenge({ workerRequests: 2, doRequests: 7, rowWrites: 6, rowReads: 90, cpuMs: 38, storageKBMonths: 0, r2ClassA: 0 }),
  // One gate contacted by a gate request (task B7, D13), billed to the account whose gates they
  // are. Creating it rides on the decision that asks (no extra request), but adds the charge
  // (balance row and the day's aggregate row) and the request row. Its answer is a request of its
  // own (Worker, authentication with the rate limit, the account's answer: 2 DO requests) that
  // updates the row and writes an audit row (kept 13 months, then deleted by compaction); the
  // decision that uses the approval deletes the row, or the alarm prunes it (1 DO request).
  // Worst case instead of an answer: it settles by timeout, which writes the row and an audit row
  // (+ its later delete) the same way. A TOTP or security-key answer also rewrites the gate row
  // (the last step used, the key's signature counter): 1 row, ~3 ms (HMAC, AES-GCM, ECDSA).
  // Notices: Web Push to up to 5 browsers (10 ms), and the announcement of an allow by timeout
  // (10 ms more). Re-verifying a dashboard device (B9) is one such gate request: asking is a free
  // dashboard request, its answer deletes the row and records the re-verification on the
  // credential's row (instead of the decision's delete) with one audit row.
  gate: withNonceChallenge({ workerRequests: 1, doRequests: 3, rowWrites: 9, cpuMs: 25, storageKBMonths: 0.5 * 13, r2ClassA: 0 }),
  // A webhook gate contacted: as a gate, plus the signed POST to the service after the decision
  // (signing ~2 ms; the subrequest itself is not billed) and the transaction that records its
  // outcome ("failed", or the synchronous answer: 1 row). A late answer arrives as a callback
  // request (the answer's Worker and DO requests, already counted).
  gate_webhook: withNonceChallenge({ workerRequests: 1, doRequests: 3, rowWrites: 10, cpuMs: 28, storageKBMonths: 0.5 * 13, r2ClassA: 0 }),
  // A Duo or Okta Verify gate contacted: as a gate, plus starting the push (a signed subrequest,
  // 2 ms) and the transaction recording it (1 row), then up to 24 status polls, each an alarm
  // wake-up of the account (1 DO request, ~2 ms incl. unsealing the vendor secret); poll times are
  // kept in memory, so a poll writes nothing until the answer arrives (already counted).
  gate_vendor: withNonceChallenge({ workerRequests: 1, doRequests: 3 + 24, rowWrites: 10, cpuMs: 28 + 48, storageKBMonths: 0.5 * 13, r2ClassA: 0 }),
  // One member invited by a group gate's request (task B17 VX7, todo/group_gate.md §7), billed
  // to the asking account on top of the gate itself. The invite: the asking account's call to the
  // member's account (1 DO request), its invite row and rate row (2 rows), a push to up to 5
  // browsers (10 ms), and the invite's later delete by the settle notice (1 DO request) or by
  // pruning (1 row). Worst case the member answers, from a device (the nonce challenge): Worker
  // request, authentication, the invite read, the registry and roster re-checks, the asking
  // account's count (request row + audit row) and the invite marked answered (+ audit row): 6 DO
  // requests, 4 rows, the two audit rows kept 13 months then deleted by compaction (2 rows), ~5 ms.
  // Per request, charged in full to each invite (one invite is the worst case): the roster's
  // member list and the registry's identity → account lookup (2 DO requests), the charge (balance
  // and the day's aggregate rows) and the request row recording the invitees (3 rows).
  // B19 also prepays each durable circle-change notice: <=3 claimed attempts, one idempotent
  // recipient row + audit, source delivery progress and later deletes. Measured in circle-changes.test.js.
  group_invite: withNonceChallenge({ workerRequests: 1, doRequests: 1 + 1 + 6 + 2, rowWrites: 2 + 1 + 4 + 2 + 3, cpuMs: 10 + 5, storageKBMonths: 2 * 0.5 * 13, r2ClassA: 0 }),
  // Issuing a confirmation (its gates are charged as gate requests): the device's request
  // (credential status with the rate limit, the account's confirm), the credential row's
  // confirmed_until, the charge on the balance row and the day's aggregate, an audit row (and its
  // deletion after 13 months), and signing the confirmation JWS.
  confirm: withNonceChallenge({ workerRequests: 1, doRequests: 2, rowWrites: 5, cpuMs: 5, storageKBMonths: 0.5 * 13, r2ClassA: 0 }),
  // One security email (task S8, D9), charged to the account when it is queued, so it is
  // prepaid before anything is sent. Queueing rides on the request that caused it (an issuance,
  // an API key...): the charge (balance row, ledger and receipt rows, both deleted by compaction
  // after 13 months: 5 rows) and the queue row with its alarm (2 rows). Sending: up to 3 alarm
  // wake-ups (one per attempt; SES is retried only when it answered that it did not take the
  // message, so at most one message is billed), each signing the request (SigV4, ~3 ms) and
  // rewriting or deleting the queue row (3 rows) and setting the next alarm (2 rows), then an
  // audit row and its later deletion (2 rows) and, for the hourly digest, its last-sent row
  // (1 row; building it reads up to 40 rows of the audit trail and devices). Verifying an address and
  // recovering by email (B9) each send one such email; the link in it, used once, costs a read's
  // worth more (src/cost-counts.test.js), and a recovery email the balance cannot pay goes free (at
  // most three an hour per account).
  notice: { workerRequests: 0, doRequests: 3, rowWrites: 15, cpuMs: 10, storageKBMonths: 0.5 * 13, r2ClassA: 0, emails: 1 },
  // One account change pushed to one of the owner's audiences (account/account-events.js): four
  // alarm rounds, each signing and posting (3 ms), and the registry's webhook lookup (5 DO
  // requests); rows: the queued event, its charge (balance, yesterday's aggregate, month archive),
  // the paid row, three retries, its delete, and the audit row of giving up with its later delete.
  account_event: { workerRequests: 0, doRequests: 5, rowWrites: 11, cpuMs: 12, storageKBMonths: 0.5 * 13, r2ClassA: 0 },
  // audience: authentication (with the rate limit), registry read, charge, registry write; 4 KB of catalog kept 13 months; compaction later deletes
  // the charge's ledger and receipt rows and the audit row. Turning account changes on or off, or
  // moving their webhook, adds the account's list and an audit row with its delete (1 DO request, 3 rows).
  // Named address lists (task B10 N3, D17), per started 1,000 ranges of a create or replace:
  // the request (authentication with the rate limit, the account's operation) and, worst case, a
  // debounced publish from the account's alarm (1 DO request); rows: the list's row, its chunk of
  // ranges, the charge (balance, ledger, receipt) and the audit row, each deleted later by
  // compaction, the alarm and the row update after publishing; ~10 ms to check and sort 1,000
  // ranges and sign; 44 KB of ranges kept 13 months; one R2 put. Also prepays the list's later
  // delete, which is free: its request (Worker, 2 DO requests), chunk deletes, the tombstone put
  // and the purge two days later (2 alarm wake-ups), audit row (8 rows).
  // Online decisions read named lists from R2 through a per-isolate 60-second cache; misses are
  // class-B reads counted, like status-list fetches, in the cost brake's free-path budget (plan §11).
  address_list: withNonceChallenge({ workerRequests: 2, doRequests: 7, rowWrites: 20, cpuMs: 13, storageKBMonths: 44 * 13 + 0.5 * 13, r2ClassA: 2 }),
  // One day of a list's published life: its copy (valid 24 h) is re-signed after 20 h, so 1.2 times
  // a day, each an alarm wake-up of the account (1 DO request), reading its chunks and signing up
  // to 600 KB (~5 ms), the row update and the next alarm (2 rows) and one R2 put.
  address_list_day: { workerRequests: 0, doRequests: 1.2, rowWrites: 2.4, cpuMs: 6, storageKBMonths: 0, r2ClassA: 1.2 },
  audience: withNonceChallenge({ workerRequests: 1, doRequests: 5, rowWrites: 11, cpuMs: 5, storageKBMonths: 4 * 13, r2ClassA: 0 }),
  ...VENDOR_COUNTS,
  // Account-wide export, one page (^account-export, GET /api/v1/export): authentication and rate
  // limit, the account's export-page (charge first, then the owner-visible views of every small
  // section on the first page and up to 200 records of each of credentials, devices, audit and
  // ledger) and the registry's owned-audience list. Reads: every small section's rows (each capped
  // per account) plus 4 × 200 paged and the credential scan, at most 5,000 rows; ~60 ms to build
  // and serialize up to ~1 MB of JSON. Its ledger row is kept 13 months.
  // A webhook address check (B10 N6), inside an online decision whose Worker request is already
  // counted: the account's prepare (cache read, aggregate charge: balance and day rows) and store
  // (the gate's cache row, rewritten), signing the check and verifying the answer (~3 ms). The
  // Worker waits on the webhook, never a Durable Object. The cache row (≤ 256 answers, ~16 KB)
  // lives as long as the gate; its storage is prepaid for 13 months.
  address_check: { workerRequests: 0, doRequests: 2, rowWrites: 4, cpuMs: 4, storageKBMonths: 16 * 13 / 256, r2ClassA: 0 },
  export: withNonceChallenge({ workerRequests: 1, doRequests: 4, rowWrites: 4, rowReads: 5000, cpuMs: 60, storageKBMonths: 0.5 * 13, r2ClassA: 0 }),
  // workload_exchange: an issue (the workload credential, its status index, records kept 13 months)
  // plus the public request's own lookups: the registry's policy index and the policy (2 DO
  // requests), the token's single-use row with its later prune and the policy's use counter (3
  // rows), fetching the issuer's keys on a cache miss (two subrequests) and an RS256 verify (~5 ms).
  // Members: workload_issue (GitHub), google_exchange, entra_exchange. The bearer form costs less
  // (no credential record or status index; the policy's record is rewritten at most monthly).
  // Apps Script is a google_exchange member: pinned client/sub checks are local and its
  // bearer form uses the same rows, requests and issuer-key fetches as a service account.
  workload_exchange: { workerRequests: 4, doRequests: 23, rowWrites: 30, cpuMs: 98, storageKBMonths: 6 * 13, r2ClassA: 1 }
};

/**
 * Money is metered against tally (tally's PLAN §6): each charge also saves the account's meter
 * state, one row more than the operation's own. The daily settlement and lease renewal run in the
 * account's alarm, once per account a day, and tally's own cost is the ledger term of the floor.
 */
export const OPERATIONS = Object.freeze(Object.fromEntries(Object.entries(COUNTED).map(([name, o]) => [name, Object.freeze({ ...o, rowWrites: o.rowWrites + 1 })])));

export { OPERATOR_MODELS, operatorListCost } from './operator-models.js';

/** Worst-case marginal cost of one operation in micro-dollars (not rounded). */
export function worstCaseCost(op) {
  const o = OPERATIONS[op];
  if (!o) throw new Error(`unknown operation ${op}`);
  const r = RATES;
  return o.workerRequests * r.workerRequest + o.doRequests * r.doRequest + o.rowWrites * r.rowWritten + (o.rowReads || 0) * r.rowRead + o.cpuMs * r.workerCpuMs + o.storageKBMonths * r.storageKBMonth + o.r2ClassA * r.r2ClassA + (o.r2ClassB || 0) * r.r2ClassB + (o.emails || 0) * r.emailMessage;
}
