// Worst-case counts for a sign-in that the user's latency rule timed (done/signin_latency.md),
// kept apart from cost-policy.js, which spreads them into OPERATIONS with the DPoP nonce challenge
// added (a device can sign in too).
export const SIGN_IN_COUNTS = {
  // login_timed: login's own counts (2 Worker requests, 7 DO requests, 6 rows, ~90 list rows read,
  // ~30 ms) plus, for at most 2 samples, the first /oauth/authorize answered 401 use_rtt_nonce
  // (the session's init, the registry read, the account's sign-in: 3 DO requests, no rows) and
  // one Worker-only POST /api/v1/rtt (an HMAC each, ~2 ms in all).
  login_timed: { workerRequests: 4, doRequests: 10, rowWrites: 6, rowReads: 90, cpuMs: 32, storageKBMonths: 0, r2ClassA: 0 }
};
