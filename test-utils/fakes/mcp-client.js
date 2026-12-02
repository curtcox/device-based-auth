/**
 * A fake MCP client (STATUS B17 VX14, todo/vendor_integrations.md §4) driven by a known-client
 * profile from src/auth/known-clients.js: it discovers DBA's authorization server, registers the
 * way that client does (a Client ID Metadata Document, or dynamic registration for loopback CLIs),
 * runs code + PKCE with a `resource` per site, checks RFC 9207 `iss`, and refreshes as the profile
 * says (rotating, or ChatGPT's stable token). One driver for every profile, so a new known client
 * is tested by adding its row.
 *
 * The owner's click on the consent page is `approve(body)`: it posts the page's body to
 * POST /oauth/authorize as the signed-in owner and returns the JSON answer.
 */
const b64u = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const random = (n = 32) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async text => b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));

/**
 * @param {{ profile: object, origin: string, fetch: (url: string, init?: object) => Promise<Response>,
 *   approve: (body: object) => Promise<object>, port?: number, assertion?: object }} options
 *   port: where a loopback client listens this time (it registers another, as Claude Code does).
 *   assertion: disposable signer from fakeClientAssertion, for a CIMD client's private_key_jwt.
 */
export function createFakeMcpClient({ profile, origin, fetch, approve, assertion, port = 49152 + Math.floor(Math.random() * 1000) }) {
  if (assertion && !profile.cimd) throw new Error('Client assertions need a CIMD profile');
  const loopback = profile.redirects[0] === 'loopback';
  // A loopback client registers one port and later listens on whatever port is free.
  const registeredRedirect = loopback ? 'http://127.0.0.1:33418/callback' : profile.redirects[0];
  const redirectUri = loopback ? `http://127.0.0.1:${port}/callback` : profile.redirects[0];
  const tokens = new Map();
  let metadata = null; let clientId = profile.cimd ?? null;

  const json = async response => ({ status: response.status, body: await response.json() });
  const form = async (params, { authenticate = true } = {}) => {
    const auth = assertion && authenticate ? { client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: await assertion.sign(metadata.token_endpoint) } : {};
    return fetch(metadata.token_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...params, ...auth }) }).then(json);
  };

  const client = {
    profile, redirectUri, tokens,
    get clientId() { return clientId; },

    /** The document a CIMD client hosts at its client_id (serve it through env.CIMD_FETCH). */
    cimdDocument() {
      return profile.cimd ? { client_id: profile.cimd, client_name: profile.name, redirect_uris: [loopback ? 'http://127.0.0.1/callback' : registeredRedirect], token_endpoint_auth_method: assertion ? 'private_key_jwt' : 'none', ...(assertion ? { token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], token_endpoint_auth_signing_alg: 'RS256', jwks_uri: assertion.jwksUri } : {}), grant_types: ['authorization_code', 'refresh_token'] } : null;
    },

    /** RFC 8414 discovery, then registration if the client has no CIMD document. */
    async register() {
      metadata = (await json(await fetch(`${origin}/.well-known/oauth-authorization-server`))).body;
      if (clientId) {
        if (!metadata.client_id_metadata_document_supported) throw new Error('server does not take Client ID Metadata Documents');
        return clientId;
      }
      const registered = await json(await fetch(metadata.registration_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: profile.name, redirect_uris: [registeredRedirect], token_endpoint_auth_method: 'none' }) }));
      if (registered.status !== 201 && registered.status !== 200) throw new Error(`registration failed: ${JSON.stringify(registered.body)}`);
      clientId = registered.body.client_id;
      return clientId;
    },

    /**
     * Authorize one site's MCP URL and redeem the code. `silent` posts the consent page's
     * only_if_granted check (what the page does before showing itself). Returns the token
     * response, or { consent_required: true }.
     */
    async connect(resource, { scope, also, silent = false } = {}) {
      if (!metadata) await client.register();
      const verifier = random(); const state = random(8);
      const answer = await approve({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', code_challenge: await sha256(verifier), code_challenge_method: 'S256', state, resource, approve: true, ...(scope ? { scope } : {}), ...(also ? { also } : {}), ...(silent ? { only_if_granted: true } : {}) });
      if (answer.consent_required) return { consent_required: true };
      if (!answer.redirect) throw new Error(`authorization refused: ${JSON.stringify(answer)}`);
      const back = new URL(answer.redirect);
      if (`${back.origin}${back.pathname}` !== redirectUri.replace(/\?.*$/, '')) throw new Error(`sent to ${back.href}, not ${redirectUri}`);
      if (back.searchParams.get('state') !== state) throw new Error('state does not match');
      if (back.searchParams.get('iss') !== metadata.issuer) throw new Error('iss does not name the authorization server (RFC 9207)');
      const result = await form({ grant_type: 'authorization_code', code: back.searchParams.get('code'), client_id: clientId, redirect_uri: redirectUri, code_verifier: verifier, resource });
      if (result.status !== 200) throw new Error(`token request failed: ${JSON.stringify(result.body)}`);
      tokens.set(resource, result.body);
      return result.body;
    },

    /** Refresh one site's tokens; checks the refresh token rotates, or stays for a stable profile. */
    async refresh(resource) {
      const before = tokens.get(resource);
      const result = await form({ grant_type: 'refresh_token', refresh_token: before.refresh_token, client_id: clientId, resource });
      if (result.status !== 200) return result;
      const rotated = result.body.refresh_token !== before.refresh_token;
      if (rotated !== (profile.refresh !== 'stable')) throw new Error(`${profile.id}: refresh token ${rotated ? 'rotated' : 'stayed'}, profile says ${profile.refresh}`);
      tokens.set(resource, result.body);
      return result;
    },

    /** Present an old refresh token again; authenticate:false models a copy without the key. */
    replay(refreshToken, resource, options) { return form({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, resource }, options); }
  };
  return client;
}
