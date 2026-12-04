// why: A billable call: the runner sends it with ?dry_run=1 first and asks you to confirm the price.
export async function run(ctx) {
  ctx.log(`A token costs ${ctx.state.quote.quote_microdollars} µ$`);
  const response = await ctx.fetch(`${ctx.sites.dba}/api/v1/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ audience: 'devicebasedauth.org' })
  });
  const body = await response.json();
  ctx.log(`${response.status}: a ${body.token_type || 'bearer'} token for ${body.expires_in} s, charged ${response.headers.get('X-DBA-Cost-Microdollars')} µ$`);
}
