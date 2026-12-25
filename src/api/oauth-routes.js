import { PUBLIC, SESSION } from '../auth/scopes.js';
import { oidcConfiguration, oidcAuthorize, oidcAuthorizePage, oidcToken, oidcUserinfo } from './oidc.js';
import { protectedResourceMetadata, registerClient, describeClient } from './mcp-oauth.js';
import { siteLink } from './site-link.js';

const V1 = '/api/v1';

/**
 * Signing in to sites (OpenID Connect) and authorizing MCP clients (OAuth), declared here and spread
 * into API_ROUTES (src/index.js), the only dispatch table.
 */
export const OAUTH_ROUTES = [
  { method: 'GET', path: '/.well-known/openid-configuration', access: PUBLIC, handler: 'oidc-configuration' },
  { method: 'GET', path: '/.well-known/oauth-authorization-server', access: PUBLIC, handler: 'oauth-configuration' },
  { method: 'GET', path: '/.well-known/oauth-protected-resource', access: PUBLIC, handler: 'oauth-resource' },
  { method: 'GET', path: '/.well-known/oauth-protected-resource/mcp', access: PUBLIC, handler: 'oauth-resource' },
  { method: 'POST', path: '/oauth/register', access: PUBLIC, handler: 'oauth-register', free: true },
  { method: 'GET', path: '/oauth/client', access: PUBLIC, handler: 'oauth-client', free: true },
  { method: 'GET', path: `${V1}/oauth/site-link`, access: SESSION, handler: 'oauth-site-link' },
  { method: 'GET', path: '/oauth/authorize', access: PUBLIC, handler: 'oidc-authorize-page' },
  { method: 'POST', path: '/oauth/authorize', access: SESSION, handler: 'oidc-authorize' },
  { method: 'POST', path: '/oauth/token', access: PUBLIC, handler: 'oidc-token' },
  { method: 'GET', path: '/oauth/userinfo', access: PUBLIC, handler: 'oidc-userinfo' }
];

/** Handlers of these routes, keyed by handler name. */
export const OAUTH_HANDLERS = {
  'oidc-configuration': (route, request, env) => oidcConfiguration(env),
  'oauth-configuration': (route, request, env) => oidcConfiguration(env, { mcp: true }),
  'oauth-resource': (route, request, env) => protectedResourceMetadata(env),
  'oauth-register': (route, request, env) => registerClient(request, env),
  'oauth-client': (route, request, env) => describeClient(request, env),
  'oauth-site-link': (route, request, env, auth) => siteLink(request, env, auth),
  'oidc-authorize-page': (route, request, env) => oidcAuthorizePage(request, env),
  'oidc-authorize': (route, request, env, auth) => oidcAuthorize(request, env, auth),
  'oidc-token': (route, request, env) => oidcToken(request, env),
  'oidc-userinfo': (route, request, env) => oidcUserinfo(request, env)
};
