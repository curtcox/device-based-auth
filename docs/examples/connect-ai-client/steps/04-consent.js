// why: The consent page reads this to show the person who is asking, where the code will go and what each scope allows.
export async function run(ctx) {
  // Client ids are URL-safe (base64url and dots), so they go into the query as they are.
  const response = await ctx.fetch(`${ctx.sites.dba}/oauth/client?client_id=${ctx.state.clientId}`);
  const client = await response.json();
  ctx.log(`"${client.client_name}" (${client.registration}), code goes to ${client.redirect_hosts.join(', ')}${client.loopback_only ? ': only this computer can receive it' : ''}`);
  ctx.show('table', client.default_scopes.map(scope => ({ 'asked by default': scope, means: client.scopes[scope] || '' })));
  ctx.log('The person approves on devicebasedauth.org (connecting an app needs a recent sign-in); the client then trades the code at the token endpoint with its PKCE verifier.');
}
