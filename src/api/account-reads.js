import { rpc } from '../utils/rpc.js';

/**
 * Routes answered by one AccountDO operation on the caller's account, with no logic of their own:
 * the route table's handler name maps to the operation and the arguments it takes.
 */
const cursor = request => new URL(request.url).searchParams.get('cursor') || undefined;

/** Handlers keyed by route handler name; each is `(route, request, env, auth)`. */
export const ACCOUNT_READ_HANDLERS = {
  account: (route, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'account'),
  transactions: (route, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'list', { prefix: 'ledger:', cursor: cursor(request) }),
  audit: (route, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'list', { prefix: 'audit:', cursor: cursor(request) }),
  'devices-list': (route, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'list-devices', { cursor: cursor(request) }),
  'devices-get': (route, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'get-device', { id: route.params.id }),
  'app-budget-check': (route, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'app-budget-check', { cid: route.params.cid }),
  'step-ups': (route, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'list-step-ups'),
  'step-up-decide': (route, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'decide-step-up', {
    id: route.params.id, approve: new URL(request.url).pathname.endsWith('/approve'), approver_device: auth.device?.payload.sub
  })
};
