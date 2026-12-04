/** Local-only service binding schemas and route summaries. */
const string = { type: 'string' };
export const serviceCircle = { type: 'object', additionalProperties: false, required: ['binding', 'gate', 'service_account', 'mode'], properties: {
  binding: { type: 'string', format: 'uuid' }, gate: string, service_account: { type: 'string', maxLength: 128 }, mode: { enum: ['bind', 'enforce'] }
} };
export const serviceCircleStatusBody = { type: 'object', additionalProperties: false, required: ['account', 'audience', 'binding'], properties: {
  account: string, audience: { const: 'hashbin.org' }, binding: { type: 'string', format: 'uuid' }
} };
export function serviceCircleSummary(route) {
  if (route.path === '/api/v1/service-circles/bind') return 'Local-only HashBin attachment (B19). The audience operator submits a device-bound credential with hashbin:circle:manage on service-circle:<binding UUID>:<gate>:<service account> and service_circle.mode=bind. Requires an active consenting circle with at least two approvers and a 15-second wait; no pending change. Saves the exact attachment atomically with authorization. Charges trust_change, including denials; dry_run quotes it. Never cache the result. See spec/service-circles.md.';
  if (route.path === '/api/v1/service-circles/status') return 'Local-only attachment read by its registered audience operator (authorize scope). Original account and binding UUID required. Returns aggregate active/released status, exact service account and release time, without a private roster. Applies due announced release transactionally. Charges decision; no-store. Errors never prove release. See spec/service-circles.md.';
  if (route.path.endsWith('/services')) return 'Local-only owner dashboard list of retained circle service attachments, including released history. Releasing one uses the separately quoted announced circle change with detach_service, and the full 24-hour wait. See spec/service-circles.md.';
}
