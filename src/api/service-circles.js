/** Aggregate binding status for the registered service operator; no owner roster is exposed. */
import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { mayActFor } from '../services/site-delegate.js';
import { circleGatesAvailable } from '../durable-objects/circle-gates.js';

export async function serviceCircleStatus(request, env, auth) {
  assert(circleGatesAvailable(env), 'not_found', 'Service circles are turned off on this server', 404);
  const body = await readJson(request, 2048);
  assert(Object.keys(body).sort().join(',') === 'account,audience,binding' && body.audience === 'hashbin.org' && typeof body.account === 'string' && /^[A-Za-z0-9:_-]{1,128}$/.test(body.account) &&
    typeof body.binding === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(body.binding), 'invalid_circle_binding', 'Send the original service binding');
  const registered = await rpc(env.REGISTRY, 'global', 'get', { name: body.audience });
  assert(mayActFor(registered, auth.account), 'forbidden', 'Only this service operator may read its binding', 403);
  const paid = await rpc(env.ACCOUNTS, auth.account, 'charge', { kind: 'decision', amount: price('decision'), aggregate: true });
  const status = await rpc(env.ACCOUNTS, body.account, 'service-circle-status', { audience: body.audience, binding: body.binding });
  return { ...status, cost_microdollars: paid.charged };
}
