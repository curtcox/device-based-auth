// why: What the job sends: its own GitHub OIDC token, the policy id and a public key made in the job. This id names no policy, so it is refused before any token is checked. The runner still asks you to confirm the full price of an exchange, above this example's maximum; a refused one is not charged.
export async function run(ctx) {
  const response = await ctx.fetch(`${ctx.sites.dba}/api/v1/workload/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
      subject_token: 'not-a-real-github-token',
      policy: 'wtp_0000000000000000'
    })
  });
  const body = await response.json();
  ctx.log(`${response.status} ${body.code}: ${body.error}`);
  ctx.log('With a real policy the token\'s issuer, signature, audience, single use and every match field are checked; the credential lasts at most an hour and is never renewed.');
}
