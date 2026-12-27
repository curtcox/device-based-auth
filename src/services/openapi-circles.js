/** Circle and service binding schemas and route summaries (B19; the `circles` flag turns them off). */
const string = { type: 'string' };
export const serviceCircle = { type: 'object', additionalProperties: false, required: ['binding', 'gate', 'service_account', 'mode'], properties: {
  binding: { type: 'string', format: 'uuid' }, gate: string, service_account: { type: 'string', maxLength: 128 }, mode: { enum: ['bind', 'enforce'] }
} };
export const serviceCircleStatusBody = { type: 'object', additionalProperties: false, required: ['account', 'audience', 'binding'], properties: {
  account: string, audience: { const: 'hashbin.org' }, binding: { type: 'string', format: 'uuid' }
} };

const ROSTER_SUMMARY = 'Person-owned circle (B19): consented circle roster; up to 8 circles an account, made with POST /gates { kind: "circle", label, n?, min_wait_s?, on_deny? }, where on_deny is "veto" (default, one refusal stops a request) or "vote" (a refusal is one vote). GET /circles/:id shows members and independent sharing flags; POST /circles/:id/invitations { account, label } needs Idempotency-Key and costs trust_change (replays return the original private fragment link). DELETE an invitation cancels it. POST /circle-invitations/inspect or /accept { token } inspects or explicitly accepts a target-bound link. GET /circle-memberships lists accepted roles; PUT the member or membership sharing route { enabled } stops disclosure immediately without removing the approval role. Changes: GET /circles/:id/change-quote; POST /circles/:id/changes with Idempotency-Key and { version, max_cost_microdollars, n?, min_wait_s?, on_deny?, remove_members?, enable_members?, delete? }. Strengthening applies immediately; weakening waits 24 hours after durable inbox announcements. GET or DELETE /circles/:id/changes/:change reads or cancels a pending change; GET /circle-notices lists your announcements. Silence denies circle actions; policy changes invalidate outstanding approvals. See spec/circles.md.';
const ROSTER_HANDLERS = ['circles', 'circle', 'circle-notices', 'circle-notice', 'circle-memberships', 'circle-change-quote', 'circle-change-status', 'circle-change', 'circle-change-cancel',
  'circle-member-sharing', 'circle-membership-sharing', 'circle-invite', 'circle-invitation-cancel', 'circle-invitation-inspect', 'circle-invitation-accept'];

/** Circle route summaries (B19), keyed by route handler name; spread into SUMMARIES. */
export const CIRCLE_SUMMARIES = {
  ...Object.fromEntries(ROSTER_HANDLERS.map(name => [name, ROSTER_SUMMARY])),
  'circle-services': 'Owner dashboard list of retained circle service attachments, including released history. Releasing one uses the separately quoted announced circle change with detach_service, and the full 24-hour wait. See spec/service-circles.md.',
  'circle-policy': 'Aggregate circle policy (B19). Scope circles:read; device resources name gate ids. Returns the authenticated account, server checked_at, effective gate state/version/quorum/wait, aggregate authority/disclosure counts and pending change/notice timing. No roster, invitation, approval or edit powers. No-store snapshot, not authorization; missing referenced state fails closed. See spec/circles.md.',
  'service-circle-bind': 'HashBin attachment (B19). The audience operator submits a device-bound credential with hashbin:circle:manage on service-circle:<binding UUID>:<gate>:<service account> and service_circle.mode=bind. Requires an active consenting circle with at least two approvers and a 15-second wait; no pending change. Saves the exact attachment atomically with authorization. Charges trust_change, including denials; dry_run quotes it. Never cache the result. See spec/service-circles.md.',
  'service-circle-status': 'Attachment read by its registered audience operator (authorize scope). Original account and binding UUID required. Returns aggregate active/released status, exact service account and release time, without a private roster. Applies due announced release transactionally. Charges decision; no-store. Errors never prove release. See spec/service-circles.md.',
};
