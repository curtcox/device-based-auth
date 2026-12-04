/**
 * Fake Anthropic Linked billing & Claude Platform OAuth server (STATUS B17 VX10/VX14, B13 AN7):
 * verifies WIF client assertions (`dba:operator:anthropic`) against DBA's workload JWKS, supports
 * user_profiles, PAR, code exchange with PKCE S256, connection health checks, token revocation,
 * and Messages calls carrying `anthropic-user-profile-id` + `billing_policy.bill_to = "user_profile"`.
 */
import { verifyJwt } from '../../packages/verify/src/jwt.js';
import { b64u } from '../../packages/verify/src/jose.js';
import { LINKED_BILLING_AUDIENCE, LINKED_BILLING_BETA, LINKED_BILLING_ISSUER } from '../../src/services/claude-linked-billing.js';

const form = body => Object.fromEntries(new URLSearchParams(body));

async function s256(verifier) {
  return b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

/**
 * @param {{ jwks: () => Promise<object>, issuer: string, clientId: string, operatorSub?: string }} config
 */
export function fakeAnthropicLinked({ jwks, issuer, clientId, operatorSub = 'dba:operator:anthropic' }) {
  let seq = 0;
  const profiles = new Map();
  const pars = new Map();
  const codes = new Map();
  const connections = new Map();
  const revokedTokens = [];
  const calls = [];
  let nextMessageError = null;

  async function verifyAssertion(params) {
    if (params.client_id !== clientId) return 'wrong_client_id';
    if (params.client_assertion_type !== 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer') return 'wrong_assertion_type';
    let payload;
    try {
      ({ payload } = await verifyJwt(params.client_assertion, await jwks(), { issuer, audience: LINKED_BILLING_AUDIENCE, algs: ['ES256'] }));
    } catch (error) { return error.message; }
    if (payload.sub !== operatorSub) return 'wrong_subject';
    return null;
  }

  /** Simulate the user approving the PAR in Claude Console and returning `{ code, state, iss }`. */
  function approvePar(requestUri, { organization_id = 'org_claude_acme' } = {}) {
    const par = pars.get(requestUri);
    if (!par) throw new Error(`unknown request_uri ${requestUri}`);
    const code = `clcode_${++seq}`;
    codes.set(code, { ...par, organization_id });
    return { code, state: par.state, iss: LINKED_BILLING_ISSUER };
  }

  function setConnectionStatus(connectionId, status) {
    const conn = connections.get(connectionId);
    if (conn) conn.status = status;
  }

  function failNextMessage(status, body) {
    nextMessageError = { status, body };
  }

  const fetcher = async (url, init = {}) => {
    const href = String(url);
    const method = init.method || 'GET';
    const body = typeof init.body === 'string' ? init.body : '';
    const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    calls.push({ url: href, method, headers, body });

    if (href === 'https://api.anthropic.com/v1/user_profiles' && method === 'POST') {
      if (!headers.authorization?.startsWith('Bearer ')) return Response.json({ error: { type: 'authentication_error' } }, { status: 401 });
      const data = JSON.parse(body);
      const id = `uprof_${String(++seq).padStart(4, '0')}`;
      profiles.set(id, { id, external_id: data.external_id });
      return Response.json({ id, external_id: data.external_id });
    }

    if (href === 'https://identity.anthropic.com/oauth/par' && method === 'POST') {
      const p = form(body);
      const bad = await verifyAssertion(p);
      if (bad) return Response.json({ error: 'invalid_client', error_description: bad }, { status: 401 });
      if (!profiles.has(p.user_profile_id)) return Response.json({ error: 'invalid_request', error_description: 'unknown user_profile_id' }, { status: 400 });
      if (p.scope !== 'billing:attribution offline_access' || p.connection_type !== 'organization_shared' || p.connection_auth_target !== 'platform') {
        return Response.json({ error: 'invalid_request', error_description: 'missing linked billing params' }, { status: 400 });
      }
      const request_uri = `urn:ietf:params:oauth:request_uri:clpar_${++seq}`;
      pars.set(request_uri, p);
      return Response.json({ request_uri, expires_in: 300 }, { status: 201 });
    }

    if (href === 'https://identity.anthropic.com/oauth/token' && method === 'POST') {
      const p = form(body);
      const bad = await verifyAssertion(p);
      if (bad) return Response.json({ error: 'invalid_client', error_description: bad }, { status: 401 });
      const entry = codes.get(p.code);
      if (!entry || entry.redirect_uri !== p.redirect_uri) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      if (await s256(p.code_verifier || '') !== entry.code_challenge) return Response.json({ error: 'invalid_grant', error_description: 'pkce_mismatch' }, { status: 400 });
      codes.delete(p.code);
      const connection_id = `ocon_${String(++seq).padStart(4, '0')}`;
      const refresh_token = `clrt_${++seq}_${'x'.repeat(16)}`;
      connections.set(connection_id, { connection_id, user_profile_id: entry.user_profile_id, organization_id: entry.organization_id, status: 'active', refresh_token });
      return Response.json({ token_type: 'Bearer', access_token: `clat_${++seq}`, refresh_token, connection_id, organization_id: entry.organization_id, expires_in: 3600 });
    }

    if (href === 'https://identity.anthropic.com/oauth/revoke' && method === 'POST') {
      const p = form(body);
      const bad = await verifyAssertion(p);
      if (bad) return Response.json({ error: 'invalid_client' }, { status: 401 });
      revokedTokens.push(p.token);
      for (const conn of connections.values()) if (conn.refresh_token === p.token) conn.status = 'revoked';
      return new Response(null, { status: 200 });
    }

    const connMatch = href.match(/^https:\/\/api\.anthropic\.com\/v1\/user_profiles\/([^/]+)\/connections\/([^/]+)$/);
    if (connMatch && method === 'GET') {
      if (!headers.authorization?.startsWith('Bearer ')) return Response.json({ error: { type: 'authentication_error' } }, { status: 401 });
      const [, uprof, ocon] = connMatch;
      const conn = connections.get(ocon);
      if (!conn || conn.user_profile_id !== uprof) return Response.json({ error: { type: 'not_found_error' } }, { status: 404 });
      return Response.json({ id: conn.connection_id, user_profile_id: conn.user_profile_id, organization_id: conn.organization_id, status: conn.status });
    }

    if (href === 'https://api.anthropic.com/v1/messages' && method === 'POST' && headers['anthropic-user-profile-id']) {
      if (headers['anthropic-beta'] !== LINKED_BILLING_BETA) {
        return Response.json({ error: { type: 'invalid_request_error', message: 'missing linked billing beta header' } }, { status: 400 });
      }
      const req = JSON.parse(body);
      if (req.billing_policy?.bill_to !== 'user_profile') {
        return Response.json({ error: { type: 'invalid_request_error', message: 'missing billing_policy.bill_to=user_profile' } }, { status: 400 });
      }
      if (nextMessageError) {
        const err = nextMessageError; nextMessageError = null;
        return Response.json(err.body, { status: err.status });
      }
      const conn = [...connections.values()].find(c => c.user_profile_id === headers['anthropic-user-profile-id']);
      if (!conn || conn.status !== 'active') {
        return Response.json({ error: { type: 'user_profile_billing_not_authorized', message: 'User profile billing is not authorized' } }, { status: 403 });
      }
      if (req.stream) {
        const sse = 'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_lb_stream"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n';
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      }
      return Response.json({ id: `msg_lb_${++seq}`, type: 'message', model: req.model, content: [{ type: 'text', text: 'linked ok' }], usage: { input_tokens: 12, output_tokens: 6 } });
    }

    return null;
  };

  return { fetcher, approvePar, setConnectionStatus, failNextMessage, profiles, connections, revokedTokens, calls };
}
