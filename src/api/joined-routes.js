import { receiptSource } from '../services/joined-events.js';

const V1 = '/api/v1';

/**
 * Joined accounts (task B11, todo/joined_accounts.md), declared literally here and spread into
 * API_ROUTES (src/index.js), which stays the only dispatch table.
 */
export const JOINED_ROUTES = [
  { method: 'GET', path: `${V1}/joined`, access: 'joined:read', handler: 'joined', billable: 'joined_read', query: [{ name: 'fresh', in: 'query', schema: { enum: ['1'] }, description: 'Skip the 60-second sibling cache.' }] },
  { method: 'POST', path: `${V1}/joined`, access: 'joined:write', handler: 'joined', billable: 'issue' },
  { method: 'PATCH', path: `${V1}/joined`, access: 'joined:write', handler: 'joined' },
  { method: 'DELETE', path: `${V1}/joined`, access: 'joined:write', handler: 'joined' },
  // Site events through subetha (J7): owner consent; sites trade their key for publish tokens and
  // show DBA the account events they published (receipts), which mark its cached summary stale.
  { method: 'GET', path: `${V1}/joined/events`, access: 'joined:write', handler: 'joined-events' },
  { method: 'POST', path: `${V1}/joined/events`, access: 'joined:write', handler: 'joined-events', billable: 'issue' },
  { method: 'DELETE', path: `${V1}/joined/events`, access: 'joined:write', handler: 'joined-events' },
  { method: 'POST', path: `${V1}/joined/event-token`, access: 'events:issue', bodyResource: 'source', handler: 'joined-event-token', billable: 'event_token' },
  { method: 'POST', path: `${V1}/joined/event-receipt`, access: 'events:issue', bodyResource: (body, env) => receiptSource(env, body.event)?.name, handler: 'joined-event-receipt', billable: 'event_receipt' },
];
