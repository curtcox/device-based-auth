// why: Codes are signed, single-use and live 60 seconds, so a made-up one is refused; with a real one the answer holds id_token and access_token.
export async function run(ctx) {
  const response = await ctx.fetch(ctx.state.discovery.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: 'dbac_not-a-real-code', ...ctx.state.token }).toString()
  });
  const answer = await response.json();
  ctx.log(`${response.status} ${answer.error}: ${answer.error_description}`);
  ctx.log(`With a real code: an ES256 id_token (verify it against ${new URL(ctx.state.discovery.jwks_uri).pathname}) whose sub is the account id, valid 10 minutes; the site is charged the login price.`);
}
