// why: Balances are reported in each site's own unit and converted to micro-dollars here; a site that did not answer is listed in errors.
export async function run(ctx) {
  const joined = ctx.state.joined;
  ctx.show('table', joined.sites.map(site => ({ site: site.site, joined: site.joined, balance_microdollars: site.balance_microdollars ?? null })));
  ctx.log(`Total ${joined.total_balance_microdollars} µ$; errors: ${JSON.stringify(joined.errors)}`);
}
