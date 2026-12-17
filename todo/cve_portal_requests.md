# Requests from the CVE portal

Status: **requested, nothing decided.** These gaps were found while planning the CVE portal
([curtcox/cve](https://github.com/curtcox/cve), `docs/research/dba.md` §4). The portal is a DBA
audience (`go.cve.red`) that ties access to device, zone, hours and passkey gates. Task:
`^cve-portal` in [TASKS.md](../TASKS.md).

## `^status-drift-net`: status text drift

The code is ahead of the docs.

- `master_plan.md` §3.6 says `net` rules for sign-in and confirmations are not built, and that the
  browser SDK's latency side is in no release.
- But `src/auth/dba-net.js`, `src/gates-confirmation.test.js` and `src/sign-in-latency.test.js`
  show the `net` rules are built, and `spec/credential.md` §4 says the browser SDK answers timed
  nonces from v1.5.0.
- `spec/circles.md` and `spec/service-circles.md` say local-only, while B19 says deployed.

Bring the text in line with the code.

## `^stale-status-reads`: reads on a stale status list (owner decision)

`spec/credential.md` §5 requires verifiers to fail closed when the status list cannot be fetched.
So a DBA outage longer than the cache (≤5 minutes) locks out every relying party. The options:

1. Keep the rule as it is. Relying parties bring their own break-glass path, or wait.
   **Owner, 2026-12-17:** the CVE portal waits out DBA outages, or fixes DBA outside the portal,
   so it does not need option 2.
2. Define an opt-in, bounded, audited mode in which read-only actions continue on the last
   verified list until its signed `exp`.

## `^thirdparty-connectors`: connector tokens for other audiences

Connector records (`spec/credential.md` §6d) cover first-party sites' MCP servers. The portal wants
agents to reach its own MCP endpoint with the same consent, monthly caps and revocation.

## `^cloudflare-stripe-links`: Cloudflare and Stripe

Without these, the portal must store a Cloudflare API token and a Stripe restricted key. Find out
whether either vendor offers workload federation, or short-lived scoped tokens that DBA could mint
per operation the way provider links do. If neither does, record them as unsupported.

## `^polygon-areas`: polygon areas

Zones such as a highway beltway are polygons, but `where.areas` holds only circles
(`spec/evaluation.md` §3.4). A polygon member with a bounded vertex count would keep evaluation
cheap and offline. The portal uses a single circle meanwhile.

## `^location-reliability`: location reliability tool (owner request)

Per device and over time, the tool would compare:

- network geolocation;
- device-reported location and its accuracy;
- address-list and DNS matches;
- round-trip latency;
- deliberate VPN and relay tests.

It would report, for each area, how often a check passes when it should (pass rate) and passes
when it should not (false-pass rate). Users could then choose which evidence each grant relies on.

## `^named-area-lists`: named area and time-window lists

These would be signed and published like address lists (`spec/credential.md` §7a). Owners could
then change geofences and hours without reissuing every credential. As with address lists,
widening needs a recent sign-in, and narrowing applies at once.
