/**
 * HTTP route dispatcher for VX3 operator-app data platforms (STATUS B17 VX3, B12 GH1).
 *
 * Each registered vendor adapter (`github`, and later `microsoft` MS1 and `google` GO1) shares the
 * same vendor-neutral core (`src/providers/platform/core.js`) and Durable Object (`ProviderDO`).
 */
import { assert } from '../utils/errors.js';
import github from '../providers/platform/github.js';
import microsoft from '../providers/platform/microsoft.js';
import google from '../providers/platform/google.js';
import {
  installInfo, connectInstallation, listInstallations, disconnectInstallation,
  revokeHandedTokens, handoutToken, proxyRequest, receiveGithubWebhook, revokeTokensForCids
} from '../providers/platform/core.js';
import { listRoutes, createRoute, deleteRoute } from '../providers/platform/routes.js';
import { WATCHES, createWatchRoute, removeWatch, receiveWatch } from '../providers/platform/watches.js';
import { importSource } from '../providers/platform/imports.js';
import { receivePubsub } from '../providers/platform/pubsub-push.js';

export const PLATFORM_ADAPTERS = Object.freeze({ github, microsoft, google });

/** Dispatch one VX3 operator-app route. */
export async function handleProviderPlatform(route, request, env, auth) {
  const adapter = PLATFORM_ADAPTERS[route.provider];
  assert(adapter, 'not_found', 'Unknown provider platform', 404);
  switch (route.handler) {
    case 'provider-install-info': return installInfo(adapter, env);
    case 'provider-installs':
      if (request.method === 'GET') return listInstallations(adapter, env, auth);
      if (request.method === 'POST') return connectInstallation(adapter, request, env, auth);
      if (request.method === 'DELETE') return disconnectInstallation(adapter, route, env, auth);
      break;
    case 'provider-revoke-tokens': return revokeHandedTokens(adapter, route, request, env, auth);
    case 'provider-routes':
      if (request.method === 'GET') return listRoutes(adapter, env, auth);
      if (request.method === 'POST') return WATCHES[adapter.id] ? createWatchRoute(adapter, request, env, auth) : createRoute(adapter, request, env, auth);
      if (request.method === 'DELETE') return deleteRoute(adapter, route, env, auth, (inst, watch) => removeWatch(env, adapter.id, inst, auth.account, watch));
      break;
    case 'provider-watch':
    case 'provider-watch-lifecycle':
      if (WATCHES[adapter.id]) return receiveWatch(adapter, route, request, env);
      break;
    case 'provider-pubsub':
      if (adapter.id === 'google') return receivePubsub(request, env, route);
      break;
    case 'provider-token': return handoutToken(adapter, request, env, auth);
    case 'provider-proxy': return proxyRequest(adapter, route, request, env, auth);
    case 'provider-import': return importSource(adapter, request, env, auth);
    case 'provider-webhook':
      if (adapter.id === 'github') return receiveGithubWebhook(adapter, request, env);
      break;
  }
  assert(false, 'not_found', 'Not found', 404);
}

/** Revoke any handed-out vendor tokens bound to revoked DBA credentials. */
export const revokeProviderTokensForCids = (env, account, installs, cids) =>
  revokeTokensForCids(env, account, installs, cids, PLATFORM_ADAPTERS);
