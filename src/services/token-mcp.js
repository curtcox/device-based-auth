import { object, read, string, write } from './tool-schema.js';

/**
 * MCP tools for enrollment tokens (^enrollment-token-requests). Only making one asks the owner;
 * its secret is sealed to the asker's key, as an API key's is, so it never passes through a tool.
 */
const path = '/api/v1/enrollment-tokens';
const scope = 'credentials:issue';

export const TOKEN_TOOLS = [
  { name: 'list_enrollment_tokens', title: 'List enrollment tokens', annotations: read, thirdParty: ['name'], scope, description: 'The account\'s enrollment tokens: name, template, uses, max_uses, expires_at and state, never secrets.', inputSchema: object(), path },
  { name: 'create_enrollment_token', title: 'Ask for an enrollment token', annotations: write(false, false), thirdParty: ['summary'], scope, noOAuth: true, invoking: 'Asking the owner…', invoked: 'Token requested', description: 'Ask the account owner to approve an enrollment token: up to max_uses machines (1–10000, default 1) may then enroll for aud with grants, unapproved, for expires_in_days (default 7, at most 90). Each enrollment is charged issue; attestation a grant asks for is still checked. As with create_api_key, the secret is sealed to seal_to and collected once at POST /api/v1/change-requests/{id}/collect by this credential; `dba enrollment-tokens create` does it all. Show the user summary and approve_url. Charged change_request. Device credentials only.', inputSchema: object({ name: string, aud: { type: 'array', items: string }, grants: { type: 'array', items: { type: 'object' } }, lifetime_seconds: { type: 'integer' }, max_uses: { type: 'integer' }, expires_in_days: { type: 'number' }, seal_to: { type: 'object' }, wait_seconds: { type: 'integer' } }, ['aud', 'grants', 'seal_to']), path: '/api/v1/change-requests', method: 'POST', body: ({ wait_seconds, ...params }) => ({ kind: 'enrollment_token_create', params, wait_seconds }) },
  { name: 'revoke_enrollment_token', title: 'Revoke an enrollment token', annotations: write(true, true), thirdParty: ['name'], scope, invoking: 'Revoking the token…', invoked: 'Token revoked', description: 'Stop an enrollment token at once; devices it enrolled keep their credentials. It cannot be undone, and needs no approval.', inputSchema: object({ id: string }, ['id']), path: `${path}/:id`, method: 'DELETE' }
];
