/**
 * Step-up authorization for MCP clients (STATUS B17 VX6; MCP authorization, "scope challenge
 * handling"; RFC 6750 §3.1): when an OAuth client's token lacks a scope a tool needs, answer 403
 * with `WWW-Authenticate: Bearer error="insufficient_scope", scope="…"` naming everything the
 * client already has plus what it needs, so it can send the owner back to the consent screen
 * for exactly that and retry. Nothing is charged for a refused call.
 *
 * Only OAuth clients get the challenge: an API key or an agent key cannot re-authorize, so they
 * keep getting a tool error that says what to change.
 */

const quoted = value => String(value).replace(/[\\"]/g, '');

/**
 * The scope to ask for: what was granted, then what is missing, each once, in that order.
 * @param {string[]} granted
 * @param {string[]} needed
 */
export function stepUpScope(granted, needed) {
  return [...new Set([...granted, ...needed])].join(' ');
}

/**
 * The 403 answer. `metadata` is the resource's RFC 9728 metadata URL.
 * @param {{ metadata: string, scope: string, description: string, headers?: object }} args
 */
export function scopeChallenge({ metadata, scope, description, headers = {} }) {
  return new Response(JSON.stringify({ error: description, code: 'insufficient_scope', scope }), {
    status: 403,
    headers: {
      'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers,
      'WWW-Authenticate': `Bearer error="insufficient_scope", scope="${quoted(scope)}", resource_metadata="${quoted(metadata)}", error_description="${quoted(description)}"`
    }
  });
}
