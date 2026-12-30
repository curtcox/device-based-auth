// Worst-case counts for a sign-in that the user's latency rule timed (done/signin_latency.md),
// kept apart from cost-policy.js, which spreads them into OPERATIONS with the DPoP nonce challenge
// added (a device can sign in too).
export const SIGN_IN_COUNTS = {
  // login_timed: login's own counts (2 Worker requests, 7 DO requests, 6 rows, ~90 list rows read,
  // ~38 ms incl. sessions.revoked signing rounds) plus, for at most 2 samples, the first
  // /oauth/authorize answered 401 use_rtt_nonce (the session's init, the registry read, the
  // account's sign-in: 3 DO requests, no rows) and one Worker-only POST /api/v1/rtt (an HMAC each,
  // ~2 ms in all).
  login_timed: { workerRequests: 4, doRequests: 10, rowWrites: 6, rowReads: 90, cpuMs: 40, storageKBMonths: 0, r2ClassA: 0 },
  // login_device (spec/device-sign-in.md): a device signing in as itself. POST /api/v1/device-sign-in
  // is authentication with the rate limit, the registry (the record and the device's id there), the
  // account's lists and memberships a grant names, and the decision that stores the code; then the
  // token exchange (take code, registry, charge). Rows: the code put and deleted, the credential's
  // session id updated, the decision's log row put and deleted (0.5 KB for 3 months), a use
  // counted, the alarm, and the site's balance and daily aggregate; plus 4 signing rounds (~8 ms)
  // of sessions.revoked on revocation. A gate it contacts is charged apart, as gate.
  login_device: { workerRequests: 2, doRequests: 8, rowWrites: 9, rowReads: 90, cpuMs: 48, storageKBMonths: 0.5 * 3, r2ClassA: 0 }
};
