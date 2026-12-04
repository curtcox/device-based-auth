// why: The verifier below is RFC 7636's published test value so the output stays the same; a site makes a random one for every sign-in and keeps it server-side.
export async function run(ctx) {
  const config = ctx.state.discovery;
  ctx.log(`Issuer ${config.issuer}; ID tokens signed with ${config.id_token_signing_alg_values_supported.join(', ')}; PKCE ${config.code_challenge_methods_supported.join(', ')}`);
  const verifier = 'dBjftJeZ4CVP-mJ92K9qO-ZZq9Z7lZUPcuXYZFzYSfo';
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const challenge = btoa(String.fromCharCode(...digest)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const client = ctx.state.client;
  const params = { response_type: 'code', client_id: client.name, redirect_uri: client.redirect_uris[0], scope: 'openid profile device', state: 'example-state', nonce: 'example-nonce', code_challenge: challenge, code_challenge_method: 'S256' };
  // The challenge is shown by its length only: transcripts hide long base64url values.
  ctx.show('table', Object.entries(params).map(([name, value]) => ({ parameter: name, value: name === 'code_challenge' ? `SHA-256 of the verifier, ${value.length} characters` : value })));
  ctx.state.authorize = `${config.authorization_endpoint}?${new URLSearchParams(params)}`;
  ctx.state.token = { client_id: client.name, redirect_uri: client.redirect_uris[0], code_verifier: verifier };
  ctx.log(`The site sends the browser to ${new URL(config.authorization_endpoint).pathname}?…; after the person approves, the code comes back to ${params.redirect_uri} with state and iss.`);
}
