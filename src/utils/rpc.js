import { ApiError } from './errors.js';
import { CALLER_KEY_HEADER, callerKey } from './caller-key.js';
import { currentVia } from './request-context.js';
/** Invoke an internal DO operation through its private namespace binding. */
export async function rpc(namespace, id, op, args = {}) {
  const via = currentVia(); const key = callerKey(namespace);
  const response = await namespace.get(namespace.idFromName(id)).fetch(new Request('https://internal/', {
    method: 'POST', body: JSON.stringify({ ...args, op }), headers: { ...(via ? { 'DBA-Via': via } : {}), ...(key ? { [CALLER_KEY_HEADER]: key } : {}) }
  }));
  const data = await response.json();
  if (!response.ok) {
    // Internal objects use the public error envelope: details are top-level
    // fields, and must survive each hop back to the caller (for example funds needed).
    const { code, error, ...details } = data;
    throw new ApiError(response.status, code, error, details);
  }
  return data;
}

/** An operation of the one RegistryDO, which holds what must be unique across accounts. */
export const registry = (env, op, args) => rpc(env.REGISTRY, 'global', op, args);
