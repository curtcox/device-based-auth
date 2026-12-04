// why: Prices are integer micro-dollars (1 µ$ = $0.000001), so the arithmetic is exact.
export async function run(ctx) {
  const account = ctx.state.account;
  const balance = account.balance_microdollars;
  ctx.log(`Balance ${balance} µ$ ($${(balance / 1e6).toFixed(6)}); spent this month ${account.month.spent_microdollars} µ$ (${JSON.stringify(account.month.by_kind)}); this read cost ${account.cost_microdollars} µ$`);
  const rows = [];
  for (const op of ['read', 'issue']) {
    const { quote_microdollars: price } = await (await ctx.fetch(`${ctx.sites.dba}/api/v1/quote?op=${op}`)).json();
    rows.push({ op, price_microdollars: price, the_balance_covers: Math.floor(balance / price) });
  }
  ctx.show('table', rows);
}
