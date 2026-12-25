/**
 * HTTP route dispatcher for VX3 operator-app data platforms (task B17 VX3, B12 GH1).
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
  revokeHandedTokens, handoutToken, proxyRequest, revokeTokensForCids
} from '../providers/platform/core.js';
import { receiveGithubWebhook } from '../providers/platform/github-webhook.js';
import { listRoutes, createRoute, deleteRoute } from '../providers/platform/routes.js';
import { WATCHES, createWatchRoute, removeWatch, receiveWatch } from '../providers/platform/watches.js';
import { importSource } from '../providers/platform/imports.js';
import { receivePubsub } from '../providers/platform/pubsub-push.js';

const PLATFORM_ADAPTERS = Object.freeze({ github, microsoft, google });

const notFound = () => assert(false, 'not_found', 'Not found', 404);

/** A handler for one VX3 route: resolves the route's `provider` adapter, then calls `fn` with it. */
const platform = fn => (route, request, env, auth) => {
  const adapter = PLATFORM_ADAPTERS[route.provider];
  assert(adapter, 'not_found', 'Unknown provider platform', 404);
  return fn(adapter, route, request, env, auth);
};

/** Handlers of the VX3 operator-app routes, keyed by route handler name (spread into VENDOR_HANDLERS). */
export const PLATFORM_HANDLERS = {
  'provider-install-info': platform((adapter, route, request, env) => installInfo(adapter, env)),
  'provider-installs': platform((adapter, route, request, env, auth) => {
    if (request.method === 'GET') return listInstallations(adapter, env, auth);
    if (request.method === 'POST') return connectInstallation(adapter, request, env, auth);
    if (request.method === 'DELETE') return disconnectInstallation(adapter, route, env, auth);
    return notFound();
  }),
  'provider-revoke-tokens': platform(revokeHandedTokens),
  'provider-routes': platform((adapter, route, request, env, auth) => {
    if (request.method === 'GET') return listRoutes(adapter, env, auth);
    if (request.method === 'POST') return WATCHES[adapter.id] ? createWatchRoute(adapter, request, env, auth) : createRoute(adapter, request, env, auth);
    if (request.method === 'DELETE') return deleteRoute(adapter, route, env, auth, (inst, watch) => removeWatch(env, adapter.id, inst, auth.account, watch));
    return notFound();
  }),
  'provider-watch': platform((adapter, route, request, env) => WATCHES[adapter.id] ? receiveWatch(adapter, route, request, env) : notFound()),
  'provider-watch-lifecycle': platform((adapter, route, request, env) => WATCHES[adapter.id] ? receiveWatch(adapter, route, request, env) : notFound()),
  'provider-pubsub': platform((adapter, route, request, env) => adapter.id === 'google' ? receivePubsub(request, env, route) : notFound()),
  'provider-token': platform((adapter, route, request, env, auth) => handoutToken(adapter, request, env, auth)),
  'provider-proxy': platform(proxyRequest),
  'provider-import': platform((adapter, route, request, env, auth) => importSource(adapter, request, env, auth)),
  'provider-webhook': platform((adapter, route, request, env) => adapter.id === 'github' ? receiveGithubWebhook(adapter, request, env) : notFound()),
};

/** Revoke any handed-out vendor tokens bound to revoked DBA credentials. */
export const revokeProviderTokensForCids = (env, account, installs, cids) =>
  revokeTokensForCids(env, account, installs, cids, PLATFORM_ADAPTERS);
