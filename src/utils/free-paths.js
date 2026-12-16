import { RATES } from './cost-policy.js';

/**
 * Operations DBA does without charging, with their worst-case resources per call, so their cost
 * can be compared with what metering them would cost (PRINCIPLES.md §4.1.2: an unmetered cost
 * needs that comparison documented; docs/business/pricing.md "Free operations"). Counts are
 * measured by src/free-paths.test.js like OPERATIONS are by src/cost-counts.test.js; CPU is an
 * upper estimate. `covered` says where the cost is recovered, `bound` what caps it.
 */
export const FREE_PATHS = Object.freeze({
  inspect: { routes: ['POST /api/v1/inspect'], workerRequests: 1, doRequests: 1, rowWrites: 0, cpuMs: 5,
    covered: 'margin on paid operations', bound: 'PUBLIC_LIMITER and the cost brake' },
  enrollment_start: { routes: ['POST /api/v1/enrollments'], workerRequests: 1, doRequests: 0, rowWrites: 0, cpuMs: 25,
    covered: 'margin on issue (the approval it leads to)', bound: 'PUBLIC_LIMITER and the cost brake; nothing stored (a signed ticket)' },
  enrollment_describe: { routes: ['POST /api/v1/enrollments/describe'], workerRequests: 1, doRequests: 2, rowWrites: 0, cpuMs: 5,
    covered: 'margin on issue', bound: 'PUBLIC_LIMITER and the cost brake' },
  attestation_challenge: { routes: ['POST /api/v1/enrollments/attestation-challenge', 'POST /api/v1/enrollments/tpm-activation'], workerRequests: 1, doRequests: 0, rowWrites: 0, cpuMs: 10,
    covered: 'margin on issue', bound: 'PUBLIC_LIMITER and the cost brake; stateless' },
  dpop_nonce: { routes: ['POST /api/v1/dpop-nonce'], workerRequests: 1, doRequests: 1, rowWrites: 0, cpuMs: 5,
    covered: 'the nonce challenge counted in every device operation (withNonceChallenge)', bound: 'the device\'s own request limit' },
  signup_start: { routes: ['POST /api/v1/signup'], workerRequests: 1, doRequests: 0, rowWrites: 0, cpuMs: 5,
    covered: 'margin on the issue that completes the sign-up', bound: 'PUBLIC_LIMITER and the cost brake; tally pays for its own checkout' },
  mcp_registration: { routes: ['POST /oauth/register', 'GET /oauth/client'], workerRequests: 1, doRequests: 0, rowWrites: 0, cpuMs: 5,
    covered: 'margin on the token and decision calls an MCP client makes', bound: 'PUBLIC_LIMITER and the cost brake; stateless (signed client ids)' },
  prices: { routes: ['GET /api/v1/prices', 'GET /api/public/config'], workerRequests: 1, doRequests: 0, rowWrites: 0, cpuMs: 2,
    covered: 'margin on paid operations (§4.2.4 requires the list to be public)', bound: 'PUBLIC_LIMITER; computed, nothing stored' },
  books: { routes: ['GET /api/v1/books'], workerRequests: 1, doRequests: 1, rowWrites: 0, cpuMs: 2,
    covered: 'margin on paid operations (§4.3.4 asks for the books to be public)', bound: 'PUBLIC_LIMITER; cached an hour at each edge' },
  secret_scanning_secret: { routes: ['POST /api/v1/github/secret-scanning (per DBA secret)'], workerRequests: 0, doRequests: 1, rowWrites: 4, cpuMs: 3,
    covered: 'the operator, as a security service', bound: 'GitHub\'s signature (only GitHub can send) and 1,000 secrets a report' },
});

/** What metering a call would add at the least: the account's object and its meter row. */
export const METER_CHARGE = Object.freeze({ workerRequests: 0, doRequests: 1, rowWrites: 1, cpuMs: 0 });

/** Worst-case µ$ of one free call (or of metering one, for METER_CHARGE). */
export function freeCost(counts) {
  return counts.workerRequests * RATES.workerRequest + counts.doRequests * RATES.doRequest + counts.rowWrites * RATES.rowWritten + counts.cpuMs * RATES.workerCpuMs;
}
