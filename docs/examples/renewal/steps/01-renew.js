// why: Only the credential's own device may renew it, and only its current version. The SDK does this by itself at two thirds of the lifetime.
export async function run(ctx) {
  const { cid, jti } = ctx.dba.payload;
  const response = await ctx.fetch(`${ctx.sites.dba}/api/v1/credentials/${cid}/renew`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}'
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`${response.status} ${result.code}: ${result.error}`);
  ctx.log(`${jti} → ${result.jti}: same id and key (rotated: ${result.rotated}), charged ${result.cost_microdollars} µ$`);
}
