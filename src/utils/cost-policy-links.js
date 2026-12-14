// Worst-case counts for secret provider links (task B19 C5, todo/p2pmfa_circle.md "C5 design"),
// kept apart from cost-policy.js, which spreads them into OPERATIONS with the DPoP nonce challenge
// added (a device with dba:links:token can call too).
export const SECRET_LINK_COUNTS = {
  // link_call (a Twilio SMS or call, ElevenLabs speech made by devicebasedauth.org): reading the
  // link, then link_token's operation (authentication with the rate limit, the account's charge
  // on the balance row, the day's aggregate with the month archive, the link's month spend row:
  // 3 DO requests, 6 rows), unsealing the secret instead of an exchange (~1 ms) and one vendor
  // subrequest (not billed); checking the input, building the request and passing up to 2 MB of
  // audio through (~6 ms) on top of link_token's 18 ms.
  link_call: { workerRequests: 1, doRequests: 3, rowWrites: 6, cpuMs: 24, storageKBMonths: 0, r2ClassA: 0 }
};
