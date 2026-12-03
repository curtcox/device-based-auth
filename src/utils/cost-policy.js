// Provider list prices as used by cronly (checked 2026-11-15/16) and hashbin's price-floor sheet
// (2026-10-24). Operation counts come from reading this repository's code; re-audit them when
// handlers change (docs/business/pricing.md).
export const RATES = Object.freeze({
  workerRequest: 0.30, workerCpuMs: 0.02, doRequest: 0.15, rowWritten: 1, rowRead: 0.001,
  storageKBMonth: 0.2, r2ClassA: 4.5, r2ClassB: 0.36,
  // Amazon SES outbound email, $0.10 per 1,000 messages (AWS list price; D9).
  emailMessage: 100
});

export const COST_POLICY = Object.freeze({
  ...RATES, stripeRate: 0.029, stripeFixedCents: 30, revenueKept: 0.92, minimumMargin: 1.5,
  newAccountDepositCapCents: 2000, projectionBrakeCents: 2500
});

/**
 * A device's request to devicebasedauth.org's own API can first be answered 401 use_dpop_nonce
 * (its account's object started less than a minute ago and asks for its nonce, STATUS D15), so
 * each operation a device can ask for with a DPoP proof counts that challenge too: one more Worker
 * request, its authentication (1 DO request, with the rate limit) and ~2 ms to check the proof.
 * `dba curl` and `dba headers` ask POST /api/v1/dpop-nonce first instead, which costs DBA the same (the caller pays nothing for it).
 */
const withNonceChallenge = o => ({ ...o, workerRequests: o.workerRequests + 1, doRequests: o.doRequests + 1, cpuMs: o.cpuMs + 2 });

/**
 * Worst-case resources per billable operation. Each entry lists the Worker requests,
 * Durable Object requests, rows written (including later pruning deletes), CPU ms,
 * KB-months of storage it prepays, and R2 writes.
 */
export const OPERATIONS = Object.freeze({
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
  // Completing a paid sign-up (B9) reads the account's sign-up instead of the enrollment get/put;
  // the sign-up's own writes (the profile and the deposit) are a deposit's, which are free.
  // Recovering onto a new device with a recovery code is an issue given free (an empty balance must
  // not lock the owner out); each costs one code, ten per sheet, and a sheet needs a recent sign-in.
  // Recovering by gate is a gate request (charged as one, D13) plus such an issue, at most three an
  // hour per account.
  // Named address lists a grant names (B10 N3) are looked up among the account's rows (reads only).
  // A grant with require.subject (VX7) adds one read of the account's linked identities.
  // Site-events consent (B11 J7) is an issue: its events.consent notices to at most three source
  // sites ride the same prepaid webhook rounds as its one revocation audience (4 of the 8 counted),
  // on enable, on change and on stop (each replaces the pending notice; at most one per site).
  // Include recovery across a month boundary allocating a previously unused status shard.
  issue: withNonceChallenge({ workerRequests: 3, doRequests: 20, rowWrites: 27, cpuMs: 91, storageKBMonths: 6 * 13, r2ClassA: 1 }),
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
  // with organisation requirements (VX7) adds one read of the account's membership cache.
  decision: { workerRequests: 1, doRequests: 5, rowWrites: 7, cpuMs: 15, storageKBMonths: 0.5 * 3, r2ClassA: 0 },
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
  read: withNonceChallenge({ workerRequests: 1, doRequests: 4, rowWrites: 3, cpuMs: 3, storageKBMonths: 0, r2ClassA: 0 }),
  // Credential status (auth, with the rate limit), registry, charge. An X.509 certificate (B3) costs the
  // same: no registry read, one DER build and signature well inside the CPU allowance.
  token: withNonceChallenge({ workerRequests: 1, doRequests: 4, rowWrites: 3, cpuMs: 5, storageKBMonths: 0, r2ClassA: 0 }),
  // Consent (session check with the rate limit, registry, code put, code alarm) + token (take
  // code, registry, charge). Rows: code put, code taken, code deleted, balance, daily aggregate.
  login: withNonceChallenge({ workerRequests: 2, doRequests: 7, rowWrites: 6, cpuMs: 10, storageKBMonths: 0, r2ClassA: 0 }),
  // One gate contacted by a gate request (STATUS B7, D13), billed to the account whose gates they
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
  // One member invited by a group gate's request (STATUS B17 VX7, todo/group_gate.md §7), billed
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
  group_invite: withNonceChallenge({ workerRequests: 1, doRequests: 1 + 1 + 6 + 2, rowWrites: 2 + 1 + 4 + 2 + 3, cpuMs: 10 + 5, storageKBMonths: 2 * 0.5 * 13, r2ClassA: 0 }),
  // Issuing a confirmation (its gates are charged as gate requests): the device's request
  // (credential status with the rate limit, the account's confirm), the credential row's
  // confirmed_until, the charge on the balance row and the day's aggregate, an audit row (and its
  // deletion after 13 months), and signing the confirmation JWS.
  confirm: withNonceChallenge({ workerRequests: 1, doRequests: 2, rowWrites: 5, cpuMs: 5, storageKBMonths: 0.5 * 13, r2ClassA: 0 }),
  // One security email (STATUS S8, D9), charged to the account when it is queued, so it is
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
  // Authentication (with the rate limit), registry read, charge, registry write; 4 KB of catalog kept 13 months; compaction later deletes
  // the charge's ledger and receipt rows and the audit row.
  // Named address lists (STATUS B10 N3, D17), per started 1,000 ranges of a create or replace:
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
  audience: withNonceChallenge({ workerRequests: 1, doRequests: 4, rowWrites: 8, cpuMs: 5, storageKBMonths: 4 * 13, r2ClassA: 0 }),
  // Vendor operation families (STATUS B17, D37 proposed; todo/vendor_integrations.md §6).
  // trust_change: creating a provider link or a workload trust policy, or changing a link cap. Authentication (with the
  // rate limit), the registry (a policy's grants are validated against the catalog, and its id is
  // indexed for the public exchange, then unindexed if the account refuses it: 3 DO requests), the
  // account's create (1): rows are the record, its charge (balance, ledger, receipt), audit row and
  // compaction schedule, plus compaction's later deletes of ledger, receipt and audit (9), and the
  // registry index row and its delete (2); a policy also sends a security notice (Web Push to up to
  // 5 browsers, 10 ms). 4 KB of record kept 13 months. A policy that allows the bearer form also
  // allocates a status index (1 DO request, 1 row) and writes its service record (1 row, 1 KB).
  // Verifying a link and the weekly negative probe are free and counted as bounded operator costs
  // (cost monitor), not here. Optional lifecycle events prepay their own provider_event work.
  trust_change: withNonceChallenge({ workerRequests: 1, doRequests: 6, rowWrites: 13, cpuMs: 18, storageKBMonths: 5 * 13, r2ClassA: 0 }),
  // link_token: authentication (with the rate limit), the account's operation, the charge on the
  // balance row and the day's aggregate (with the month summary archive): 3 rows. A cache miss signs
  // a workload JWT (RS256 for Entra, ~2 ms) and makes up to two vendor subrequests (Google STS, then
  // IAM Credentials; not billed per call), parsing their answers (~4 ms); a refusal also saves the
  // link's state and an audit row (2 rows) and sends a notice (10 ms). Members: anthropic_, openai_,
  // azure_ and google_link_token, all this worst case (Google's two subrequests). A paid token
  // also adds to the link's month spend row (VX10 spend rows). A cap check reads that same row
  // before exchange and again in the charge transaction; at_limit is derived, with no extra writes.
  link_token: withNonceChallenge({ workerRequests: 1, doRequests: 2, rowWrites: 6, cpuMs: 18, storageKBMonths: 0, r2ClassA: 0 }),
  // provider_event (VX2 lifecycle, VX4 family): optional staging in the link transaction, its
  // aggregate charge with day/month rollover (3 rows), outbox insert/retry/delete (3), one daily
  // consent-use mark (1), and the eventual aggregate ledger flush (1). Two alarm wake-ups and
  // Subetha publish requests; two fresh access-token and event signatures (~12 ms), queue scan
  // and JSON work (~4 ms). At most 50 pending, ten per alarm, two attempts within ten minutes;
  // no unbounded retry/storage. Later VX4 adapters must fit the family floor before enabling.
  provider_event: { workerRequests: 2, doRequests: 2, rowWrites: 8, cpuMs: 16, storageKBMonths: 1, r2ClassA: 0 },
  // provider_watch_event (a Graph or Google watch route's delivery, MS4/GO4, watch-sync.js):
  // provider_event's work plus reading the changed item, or its share of a catch-up listing, with
  // the owner's token: unseal and refresh it (reseal when Graph rotates it, 1 row), one vendor GET
  // (a subrequest, not billed) and trimming its JSON (~5 ms), and rewriting the queued event with
  // the item (1 row). A catch-up that finds nothing is operator cost, bounded like the free public
  // receipt that caused it (notifications coalesce to one listing per route per alarm).
  provider_watch_event: { workerRequests: 2, doRequests: 2, rowWrites: 10, cpuMs: 21, storageKBMonths: 1, r2ClassA: 0 },
  // directory_sync (G6 directory sync, directory-sync.js: Google or Entra on a link, GitHub's
  // reconcile on an installation), one daily run: the alarm, the link or installation and its
  // delegated, app-only or members:read installation token, the charge (4 DO requests, 5 rows),
  // reading the snapshot (≤ 10 000 rows) and ≤ 50 member pages of 200 (GitHub: ≤ 100 of 100)
  // (~60 ms), the snapshot kept a day (≤ 1 MB).
  directory_sync: { workerRequests: 0, doRequests: 4, rowWrites: 5, rowReads: 10000, cpuMs: 60, storageKBMonths: 34, r2ClassA: 0 },
  // directory_fact: one roster fact written (recordMembership: roster, registry lookup and index,
  // the account's record with its audit row and their later deletion; 4 DO requests, 10 rows), its
  // snapshot row and later deletion, and its share of a batch wake and batch row.
  directory_fact: { workerRequests: 0, doRequests: 5, rowWrites: 13, cpuMs: 3, storageKBMonths: 1, r2ClassA: 0 },
  // workload_exchange: an issue (the workload credential, its status index, records kept 13 months)
  // plus the public request's own lookups: the registry's policy index and the policy (2 DO
  // requests), the token's single-use row with its later prune and the policy's use counter (3
  // rows), fetching the issuer's keys on a cache miss (two subrequests) and an RS256 verify (~5 ms).
  // Members: workload_issue (GitHub), google_exchange, entra_exchange. The bearer form costs less
  // (no credential record or status index; the policy's record is rewritten at most monthly).
  // Apps Script is a google_exchange member: pinned client/sub checks are local and its
  // bearer form uses the same rows, requests and issuer-key fetches as a service account.
  // identity_exchange (VX6 inbound assertions): the registry's identity or issuer index and the
  // account's connector check with its charge (2 DO requests); the balance row and the day's
  // aggregate, with the month summary archive on a new day (3 rows), and for an ID-JAG its
  // single-use row and that row's prune (2); a cache miss on the vendor's keys (discovery and JWKS,
  // two subrequests), an RS256 verify and the connector token's ES256 signature (~10 ms).
  // Members: entra_sso_exchange, google_addon_exchange, ema_exchange (ID-JAG, AN10).
  identity_exchange: { workerRequests: 3, doRequests: 2, rowWrites: 5, cpuMs: 14, storageKBMonths: 0, r2ClassA: 0 },
  // gateway_call (VX8, /mcp/all): the request, verifying the caller's token, the account's
  // record check with the charge on the balance row and the day's aggregate (with the month summary
  // archive on a new day: 3 rows; the per-record rate limit is in memory), signing the site's
  // 5-minute token, one subrequest to the site's MCP URL (counted as a request) and parsing up to
  // 124 KB of its answer (~8 ms). The site's own work is the site's. An agent key's HMAC check is
  // cheaper than the token's ES256 verify.
  gateway_call: { workerRequests: 2, doRequests: 1, rowWrites: 3, cpuMs: 12, storageKBMonths: 0, r2ClassA: 0 },
  // broker_fee (VX10, one model call through a link): link_token's worst case (the account's
  // operation also lists its links, up to 50 small rows read, ~2 ms) plus the vendor subrequest
  // (counted as a request), JSON.stringify of up to 1 MiB of request (~6 ms) and the streamed
  // answer passed through (no CPU per byte beyond the copy, ~2 ms). Tokens are the link owner's
  // own vendor bill. Members: claude_broker (Anthropic link); later openai_broker, foundry, gemini.
  // An OpenAI background response adds one operation remembering its link and model (a row, at
  // most one expired row dropped, kept 30 days: ~0.2 KB-month); retrieving, cancelling or
  // deleting one adds reading that row and, on delete, forgetting it (two more operations).
  // A Managed Agents session (claude-agents) is remembered the same way when started, and each read
  // of it or its events reads that row: the same bounds.
  // Observing a 401/403/429 adds one account operation with a link state and audit write; a
  // successful retry may clear its vendor-limit marker. Optional events prepay provider_event.
  // A device credential whose grant caps its spend reads its record twice (before the exchange and
  // in the charge) and rewrites it with the month's spend: one more row write, within the nine.
  broker_fee: withNonceChallenge({ workerRequests: 2, doRequests: 5, rowWrites: 9, cpuMs: 30, storageKBMonths: 1, r2ClassA: 0 }),
  // provenance_sign (VX12, one statement): authentication (with the rate limit), the charge on the
  // balance row and the day's aggregate (with the month summary archive on a new day: 3 rows),
  // validating the payload and one ES256 signature (~4 ms). Nothing is stored.
  provenance_sign: withNonceChallenge({ workerRequests: 1, doRequests: 1, rowWrites: 3, cpuMs: 8, storageKBMonths: 0, r2ClassA: 0 }),
  // provider_token (VX3 handout: POST /api/v1/<vendor>/token; members: github_token, graph_token,
  // google_token): auth (with nonce challenge), AccountDO preflight + charge (balance, daily
  // aggregate, month archive: 3 rows), ProviderDO install read + sealed handed-out token put and
  // alarm prune (3 rows), App JWT sign + AES-GCM seal + vendor token mint (and later revocation).
  provider_token: withNonceChallenge({ workerRequests: 3, doRequests: 6, rowWrites: 6, cpuMs: 18, storageKBMonths: 0.1, r2ClassA: 0 }),
  // provider_proxy (VX3 proxy: ANY /api/v1/<vendor>/proxy/*; members: github_proxy, graph_proxy,
  // google_proxy): auth (with nonce challenge), AccountDO preflight + charge (3 rows), ProviderDO
  // install/throttle/ETag read + ETag/throttle update & eviction (3 rows), request matching +
  // grant evaluation + vendor subrequest (up to 1 MiB base body).
  provider_proxy: withNonceChallenge({ workerRequests: 3, doRequests: 5, rowWrites: 6, cpuMs: 18, storageKBMonths: 0.5, r2ClassA: 0 }),
  // provider_watch (VX4(a) watch routes, per route and 30 days of renewals; members: graph_subscription,
  // google_watch). The costliest member is a Drive file channel (at most a day), renewed at two-thirds
  // of its life: 45 alarm wake-ups a month, each refreshing the owner's token (unseal, and reseal when
  // Graph rotates it: 1 row), calling the vendor (open + stop for Google) and rewriting the route
  // (1 row), ~6 ms; transient failures retry every 15 minutes within the remaining third (counted as
  // 45 more wake-ups). Each new Google channel sends one public `sync` call (a Worker request, no DO
  // request). The period's charge: the account's operation with balance, day aggregate and month
  // archive (1 DO request, 3 rows). 2 KB of route kept for the month.
  provider_watch: { workerRequests: 45, doRequests: 91, rowWrites: 183, cpuMs: 540, storageKBMonths: 2, r2ClassA: 0 },
  // provider_proxy_mib (VX3 proxy body surcharge per started MiB above the 1 MiB base cap).
  provider_proxy_mib: { workerRequests: 0, doRequests: 0, rowWrites: 0, cpuMs: 10, storageKBMonths: 0, r2ClassA: 0 },
  // operator_tokens (VX10 operator payer, the fixed part of an operator-paid call's price; the
  // tokens are priced from OPERATOR_MODELS): the hold before the call (a row, kept minutes) and the
  // settlement after it (the account's operation: the hold released and the charge with its own
  // ledger row and receipt, the balance row written twice, the hold deleted, a capped credential's
  // record rewritten: 6 rows), the operator's workload exchange when its cached token is stale (one
  // subrequest, one ES256 signature) and reading the answer's usage (~4 ms). The ledger row and
  // receipt are kept (0.5 KB-month). The hold also sets an alarm for when it would go stale (one
  // more DO request, which settles it in full if nothing did). An OpenAI call is first screened by
  // OpenAI's free moderation (operator-moderation.js): one more subrequest, and up to 1 MiB of text
  // gathered, stringified and its answer read (~10 ms). Claude and Gemini calls are not screened.
  operator_tokens: { workerRequests: 2, doRequests: 2, rowWrites: 7, cpuMs: 18, storageKBMonths: 0.5, r2ClassA: 0 },
  // operator_media (operator-media.js): the vendor's token count and up to 4 OpenAI image moderations.
  operator_media: { workerRequests: 5, doRequests: 0, rowWrites: 0, cpuMs: 12, storageKBMonths: 0, r2ClassA: 0 },
  // moderation (POST /api/v1/openai/moderations, OA8): authentication (with the rate limit), the
  // account's charge (balance row, day aggregate, month archive on a new day, a capped credential's
  // month spend: 4 rows), the operator's workload exchange when its cached token is stale (one
  // subrequest, one ES256 signature), the OpenAI subrequest, ≤ 256 KiB of text (~6 ms).
  moderation: withNonceChallenge({ workerRequests: 3, doRequests: 2, rowWrites: 4, cpuMs: 8, storageKBMonths: 0, r2ClassA: 0 }),
  workload_exchange: { workerRequests: 4, doRequests: 23, rowWrites: 30, cpuMs: 98, storageKBMonths: 6 * 13, r2ClassA: 1 }
});

/**
 * Vendor list prices for operator-paid model calls (VX10 `balance` payer), in µ$ per million
 * tokens: what the operator's own vendor organization pays. `long` applies above `above` prompt
 * tokens. A model not listed here cannot be operator-paid.
 * - Claude: Anthropic's first-party rates (checked 2026-11-03); a cache write at 2× input (the
 *   one-hour rate, the dearer one).
 * - OpenAI: developers.openai.com/api/docs/pricing, Standard tier (checked 2026-12-02); long
 *   context above 272K input tokens; cache_write is the 30-minute rate (the 12-hour one is twice
 *   it, so services/operator-families.js counts 12-hour write tokens twice).
 * - Gemini: Vertex AI Standard, cloud.google.com/model-garden/pricing (checked 2026-12-02), the
 *   non-global endpoint rates (10% above global, so whichever endpoint the operator uses is
 *   covered); Carbon and Argon at their prices from 2026-12-01; Neon and Hydrogen cache writes at
 *   the rate Google starts charging 2027-01-12 (only bounds a hold: explicit caches are refused).
 */
const m = n => Math.round(n * 1_000_000);
export const OPERATOR_MODELS = Object.freeze({
  claude: Object.freeze({
    'claude-fable-5-2': { input: m(8), cache_write: m(16), output: m(40), cache_read: m(0.2) },
    'claude-opus-5-5': { input: m(4), cache_write: m(8), output: m(20), cache_read: m(0.2) },
    'claude-sonnet-5-5': { input: m(2), cache_write: m(4), output: m(10), cache_read: m(0.1) },
    'claude-haiku-5-5': { input: m(0.1), cache_write: m(0.2), output: m(0.5), cache_read: m(0.1), long: { above: 100_000, input: m(0.5), cache_write: m(1), output: m(2.5), cache_read: m(0.5) } }
  }),
  openai: Object.freeze({
    'gpt-6.2-astra': { input: m(8), cache_write: m(10), output: m(40), cache_read: m(0.4), long: { above: 272_000, input: m(16), cache_write: m(20), output: m(60), cache_read: m(0.8) } },
    'gpt-6.2-sol': { input: m(2), cache_write: m(2.5), output: m(10), cache_read: m(0.1), long: { above: 272_000, input: m(4), cache_write: m(5), output: m(15), cache_read: m(0.2) } },
    'gpt-6.1-terra': { input: m(1), cache_write: m(1.25), output: m(5), cache_read: m(0.05), long: { above: 272_000, input: m(2), cache_write: m(2.5), output: m(7.5), cache_read: m(0.1) } },
    'gpt-6-luna': { input: m(0.1), cache_write: m(0.125), output: m(0.5), cache_read: m(0.01), long: { above: 272_000, input: m(0.2), cache_write: m(0.25), output: m(0.75), cache_read: m(0.02) } }
  }),
  gemini: Object.freeze({
    'gemini-4-neon': { input: m(3.3), cache_write: m(4.125), output: m(16.5), cache_read: m(0.165) },
    'gemini-4-hydrogen': { input: m(1.65), cache_write: m(2.0625), output: m(8.25), cache_read: m(0.0825) },
    'gemini-4-carbon': { input: m(4.4), cache_write: m(4.4), output: m(22), cache_read: m(0.22) },
    'gemini-4-argon': { input: m(4.4), cache_write: m(4.4), output: m(22), cache_read: m(0.22) }
  })
});

/**
 * The vendor's list cost of one call's usage in µ$ (not rounded): usage is
 * { input, cache_write, cache_read, output } tokens.
 */
export function operatorListCost(family, model, usage) {
  const base = OPERATOR_MODELS[family]?.[model];
  if (!base) throw new Error(`no operator rate for ${family}/${model}`);
  const prompt = usage.input + usage.cache_write + usage.cache_read;
  const r = base.long && prompt > base.long.above ? base.long : base;
  return (usage.input * r.input + usage.cache_write * r.cache_write + usage.cache_read * r.cache_read + usage.output * r.output) / 1e6;
}

/** Worst-case marginal cost of one operation in micro-dollars (not rounded). */
export function worstCaseCost(op) {
  const o = OPERATIONS[op];
  if (!o) throw new Error(`unknown operation ${op}`);
  const r = RATES;
  return o.workerRequests * r.workerRequest + o.doRequests * r.doRequest + o.rowWrites * r.rowWritten + (o.rowReads || 0) * r.rowRead + o.cpuMs * r.workerCpuMs + o.storageKBMonths * r.storageKBMonth + o.r2ClassA * r.r2ClassA + (o.r2ClassB || 0) * r.r2ClassB + (o.emails || 0) * r.emailMessage;
}

/** Gross up the credit to itemize card payment costs (hashbin/cronly). */
export function grossUp(creditCents) {
  if (!Number.isSafeInteger(creditCents) || creditCents < 0) throw new Error('Invalid credit');
  return Math.ceil((creditCents + COST_POLICY.stripeFixedCents) / (1 - COST_POLICY.stripeRate));
}
