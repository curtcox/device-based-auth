import { PUBLIC, SESSION } from '../auth/scopes.js';
import { startPairing, offerPairing, joinPairing, claimPairing, comparePairing, invitePairing, waitPairing, pairingStatus, askPairing, approvePairing, denyPairing } from './pairing.js';

const PAIRINGS = '/api/v1/pairings';

/** Adding a device by reading a screen (spec/pairing.md), spread into API_ROUTES (src/index.js). */
export const PAIRING_ROUTES = [
  { method: 'POST', path: PAIRINGS, access: PUBLIC, handler: 'pair-start', free: true },
  { method: 'POST', path: `${PAIRINGS}/join`, access: PUBLIC, handler: 'pair-join', free: true },
  { method: 'POST', path: `${PAIRINGS}/wait`, access: PUBLIC, handler: 'pair-wait', free: true },
  { method: 'POST', path: `${PAIRINGS}/offer`, access: SESSION, handler: 'pair-offer', bodyOptional: true },
  { method: 'POST', path: `${PAIRINGS}/claim`, access: SESSION, handler: 'pair-claim' },
  { method: 'POST', path: `${PAIRINGS}/compare`, access: SESSION, handler: 'pair-compare' },
  { method: 'POST', path: `${PAIRINGS}/invite`, access: SESSION, handler: 'pair-invite' },
  { method: 'POST', path: `${PAIRINGS}/status`, access: SESSION, handler: 'pair-status' },
  { method: 'POST', path: `${PAIRINGS}/ask`, access: SESSION, handler: 'pair-ask' },
  { method: 'POST', path: `${PAIRINGS}/approve`, access: SESSION, handler: 'pair-approve' },
  { method: 'POST', path: `${PAIRINGS}/deny`, access: SESSION, handler: 'pair-deny' }
];

export const PAIRING_HANDLERS = {
  'pair-start': (route, request, env) => startPairing(request, env),
  'pair-join': (route, request, env) => joinPairing(request, env),
  'pair-wait': (route, request, env) => waitPairing(request, env),
  'pair-offer': (route, request, env, auth) => offerPairing(request, env, auth),
  'pair-claim': (route, request, env, auth) => claimPairing(request, env, auth),
  'pair-compare': (route, request, env, auth) => comparePairing(request, env, auth),
  'pair-invite': (route, request, env, auth) => invitePairing(request, env, auth),
  'pair-status': (route, request, env, auth) => pairingStatus(request, env, auth),
  'pair-ask': (route, request, env, auth) => askPairing(request, env, auth),
  'pair-approve': (route, request, env, auth) => approvePairing(request, env, auth),
  'pair-deny': (route, request, env, auth) => denyPairing(request, env, auth)
};
