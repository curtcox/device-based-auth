// why: A create pays its size and 13 months of published life up front; a later change pays only the days it adds.
export async function run(ctx) {
  ctx.log(`This account has ${ctx.state.lists.items.length} address list(s)`);
  const quote = async op => (await (await ctx.fetch(`${ctx.sites.dba}/api/v1/quote?op=${op}`)).json()).quote_microdollars;
  const unit = await quote('address_list'); const day = await quote('address_list_day');
  const rows = [];
  for (const ranges of [10, 2500, 10000]) {
    const units = Math.max(1, Math.ceil(ranges / 1000));
    rows.push({ ranges, create_microdollars: units * unit + 395 * day, replace_a_day_later_microdollars: units * unit + day });
  }
  ctx.show('table', rows);
}
