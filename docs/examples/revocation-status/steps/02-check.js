// why: Inspect reads the bit from the authoritative shard, so a revocation shows at once, before the next list is published.
export async function run(ctx) {
  const response = await ctx.fetch(`${ctx.sites.dba}/api/v1/inspect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential: ctx.dba.credential, audience: 'devicebasedauth.org' })
  });
  const result = await response.json();
  ctx.log(`valid: ${result.valid}, revoked: ${result.revoked}${result.problems.length ? `, problems: ${result.problems.map(problem => problem.code).join(', ')}` : ''}`);
  ctx.log('End session in the runner revokes this credential: inspect it again afterwards to see revoked: true.');
}
