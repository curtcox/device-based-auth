// why: Registration is stateless: the client_id is itself a signed record of the name and redirect URIs, so registering stores nothing and costs nothing.
export async function run(ctx) {
  const { resource, scopes_supported: scopes } = ctx.state.resource;
  ctx.log(`${resource} is protected by ${ctx.state.resource.authorization_servers.join(', ')}; ${scopes.length} scopes, for example ${scopes.slice(0, 3).join(', ')}`);
  const response = await ctx.fetch(ctx.state.server.registration_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'Docs example agent', redirect_uris: ['http://127.0.0.1:33418/callback'], token_endpoint_auth_method: 'none' })
  });
  const client = await response.json();
  ctx.log(`${response.status}: registered "${client.client_name}", a public client (${client.token_endpoint_auth_method}) using PKCE`);
  ctx.state.clientId = client.client_id;
}
