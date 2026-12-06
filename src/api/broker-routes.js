import { AUTHENTICATED, SESSION } from '../auth/scopes.js';

const V1 = '/api/v1';

/**
 * Model-broker routes (STATUS B17 VX10), spread into VENDOR_ROUTES → API_ROUTES (`src/index.js`).
 */
export const BROKER_ROUTES = [
  // The model broker (VX10): a model family's API through the account's own provider link. Access
  // is the scope models:invoke, checked by the handler against the request's model (api/broker.js).
  { method: 'POST', path: `${V1}/claude/messages`, access: AUTHENTICATED, handler: 'broker', family: 'claude', billable: 'broker_fee', d37: true },
  // Anthropic Linked billing (STATUS B17 VX10, B13 AN7; gated by anthropic_linked_billing).
  { method: 'GET', path: `${V1}/claude/linked-billing`, access: 'links:read', handler: 'claude-linked-billing' },
  { method: 'POST', path: `${V1}/claude/linked-billing/start`, access: SESSION, handler: 'claude-linked-billing' },
  { method: 'POST', path: `${V1}/claude/linked-billing/finish`, access: SESSION, handler: 'claude-linked-billing', billable: 'trust_change', d37: true },
  { method: 'POST', path: `${V1}/claude/linked-billing/check`, access: SESSION, handler: 'claude-linked-billing' },
  { method: 'DELETE', path: `${V1}/claude/linked-billing`, access: SESSION, handler: 'claude-linked-billing' },
  { method: 'POST', path: `${V1}/openai/responses`, access: AUTHENTICATED, handler: 'broker', family: 'openai', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/openai/realtime/client_secrets`, access: AUTHENTICATED, handler: 'broker-realtime', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/openai/audio/transcriptions`, access: AUTHENTICATED, handler: 'openai-audio', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/openai/moderations`, access: AUTHENTICATED, handler: 'openai-moderation', billable: 'moderation' },
  { method: 'GET', path: `${V1}/openai/webhooks`, access: 'links:read', handler: 'openai-webhooks', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/openai/webhooks`, access: SESSION, handler: 'openai-webhooks', billable: 'trust_change', d37: true },
  { method: 'DELETE', path: `${V1}/openai/webhooks/:id`, access: SESSION, handler: 'openai-webhooks', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/openai/responses/:id`, access: AUTHENTICATED, handler: 'broker-follow-up', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/openai/responses/:id/cancel`, access: AUTHENTICATED, handler: 'broker-follow-up', billable: 'broker_fee', d37: true },
  { method: 'DELETE', path: `${V1}/openai/responses/:id`, access: AUTHENTICATED, handler: 'broker-follow-up', billable: 'broker_fee', d37: true },
  // OpenAI Batches & Anthropic Message Batches on the shared broker (VX10, OA8 §11.4, AN8).
  { method: 'GET', path: `${V1}/openai/batches`, access: AUTHENTICATED, handler: 'broker-batches', family: 'openai-batches', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/openai/batches`, access: AUTHENTICATED, handler: 'broker-batches', family: 'openai-batches', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/openai/batches/:id`, access: AUTHENTICATED, handler: 'broker-batches', family: 'openai-batches', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/openai/batches/:id/cancel`, access: AUTHENTICATED, handler: 'broker-batches', family: 'openai-batches', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/claude/batches`, access: AUTHENTICATED, handler: 'broker-batches', family: 'claude-batches', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/claude/batches`, access: AUTHENTICATED, handler: 'broker-batches', family: 'claude-batches', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/claude/batches/:id`, access: AUTHENTICATED, handler: 'broker-batches', family: 'claude-batches', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/claude/batches/:id/cancel`, access: AUTHENTICATED, handler: 'broker-batches', family: 'claude-batches', billable: 'broker_fee', d37: true },
  // OpenAI Vector Stores (VX10, B14 OA8 §11.4; non-ZDR explicitly disclosed).
  { method: 'GET', path: `${V1}/openai/vector_stores`, access: AUTHENTICATED, handler: 'openai-vector-stores', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/openai/vector_stores`, access: AUTHENTICATED, handler: 'openai-vector-stores', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/openai/vector_stores/:id`, access: AUTHENTICATED, handler: 'openai-vector-stores', billable: 'broker_fee', d37: true },
  { method: 'DELETE', path: `${V1}/openai/vector_stores/:id`, access: AUTHENTICATED, handler: 'openai-vector-stores', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/openai/vector_stores/:id/files`, access: AUTHENTICATED, handler: 'openai-vector-stores', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/openai/vector_stores/:id/files`, access: AUTHENTICATED, handler: 'openai-vector-stores', billable: 'broker_fee', d37: true },
  { method: 'DELETE', path: `${V1}/openai/vector_stores/:id/files/:file_id`, access: AUTHENTICATED, handler: 'openai-vector-stores', billable: 'broker_fee', d37: true },
  // Anthropic Files API (VX10, B13 AN11 §12.3): list, metadata, content download (with SHA-256) and delete.
  { method: 'GET', path: `${V1}/claude/files`, access: AUTHENTICATED, handler: 'claude-files', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/claude/files/:id`, access: AUTHENTICATED, handler: 'claude-files', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/claude/files/:id/content`, access: AUTHENTICATED, handler: 'claude-files', billable: 'broker_fee', d37: true },
  { method: 'DELETE', path: `${V1}/claude/files/:id`, access: AUTHENTICATED, handler: 'claude-files', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/gemini/generate`, access: AUTHENTICATED, handler: 'broker', family: 'gemini', billable: 'broker_fee', d37: true },
  // Managed Agents sessions and usage reports through provider links (VX10).
  { method: 'GET', path: `${V1}/claude/usage`, access: 'links:read', handler: 'broker-usage', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/azure/usage`, access: 'links:read', handler: 'broker-azure-usage', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/claude/sessions`, access: AUTHENTICATED, handler: 'broker-session-create', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/claude/sessions/:id`, access: AUTHENTICATED, handler: 'broker-session-read', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/claude/sessions/:id/events`, access: AUTHENTICATED, handler: 'broker-session-read', events: true, billable: 'broker_fee', d37: true }
];
