import { withNonceChallenge } from './cost-policy-nonce.js';

// Worst-case counts of the vendor operation families (links, workloads, brokers, the operator-app
// platforms and the gateway), kept apart from cost-policy.js, which spreads them into OPERATIONS.
export const VENDOR_COUNTS = {
  // Vendor operation families (task B17, D37 proposed; todo/vendor_integrations.md §6).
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
  // B19 invitation/change creation fits this family; recipient notices prepay group_invite separately.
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
  workload_exchange: { workerRequests: 4, doRequests: 23, rowWrites: 30, cpuMs: 98, storageKBMonths: 6 * 13, r2ClassA: 1 },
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
  // 124 KB of its answer (~8 ms). A task-augmented call (`params.task`) also writes `mcptask:<id>`,
  // updates it on completion or free `tasks/cancel`, and prunes it on expiry in the alarm (3 more
  // rows, 1 DO request for the alarm + 1 for cancel, ≤ 15 min TTL ≈ 0.1 KB-month). The site's own
  // work is the site's. An agent key's HMAC check is cheaper than the token's ES256 verify.
  gateway_call: { workerRequests: 2, doRequests: 3, rowWrites: 7, cpuMs: 16, storageKBMonths: 0.1, r2ClassA: 0 },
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
  // google_token): auth (with nonce challenge), AccountDO hold + settlement (the lease twice,
  // balance with the daily aggregate, month archive: 4 rows), ProviderDO install read + sealed handed-out token put and
  // alarm prune (3 rows), App JWT sign + AES-GCM seal + vendor token mint (and later revocation).
  provider_token: withNonceChallenge({ workerRequests: 3, doRequests: 6, rowWrites: 7, cpuMs: 18, storageKBMonths: 0.1, r2ClassA: 0 }),
  // provider_proxy (VX3 proxy: ANY /api/v1/<vendor>/proxy/*; members: github_proxy, graph_proxy,
  // google_proxy): auth (with nonce challenge), AccountDO hold + settlement (4 rows), ProviderDO
  // install/throttle/ETag read + ETag/throttle update & eviction (3 rows), request matching +
  // grant evaluation + vendor subrequest (up to 1 MiB base body).
  provider_proxy: withNonceChallenge({ workerRequests: 3, doRequests: 5, rowWrites: 7, cpuMs: 18, storageKBMonths: 0.5, r2ClassA: 0 }),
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
  moderation: withNonceChallenge({ workerRequests: 3, doRequests: 2, rowWrites: 4, cpuMs: 8, storageKBMonths: 0, r2ClassA: 0 })
};
