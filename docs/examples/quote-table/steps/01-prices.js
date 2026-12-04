// why: Quotes are public and free. Add any operation name from the price list to the array.
export async function run(ctx) {
  const rows = [];
  for (const op of ['read', 'issue', 'renew', 'token', 'gate']) {
    const response = await ctx.fetch(`${ctx.sites.dba}/api/v1/quote?op=${op}`);
    const { quote_microdollars: price } = await response.json();
    rows.push({ op, microdollars: price, per_1000_calls: `$${(price * 1000 / 1e6).toFixed(3)}` });
  }
  ctx.show('table', rows);
}
