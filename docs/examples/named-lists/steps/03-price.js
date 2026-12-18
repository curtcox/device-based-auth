// why: A create pays its size and 13 months of published life up front; a later change pays only the days it adds.
export async function run(ctx) {
  ctx.log(`This account has ${ctx.state.areas.items.length} area list(s) and ${ctx.state.hours.items.length} hours list(s)`);
  const quote = async op => (await (await ctx.fetch(`${ctx.sites.dba}/api/v1/quote?op=${op}`)).json()).quote_microdollars;
  const unit = await quote('address_list'); const day = await quote('address_list_day');
  // A circle is about 50 bytes of JSON; a 64-corner polygon about 2.5 KiB.
  const rows = [];
  for (const [list, bytes] of [['10 circles', 500], ['256 circles', 13000], ['40 polygons of 64 corners', 100000]]) {
    const units = Math.max(1, Math.ceil(bytes / 16384));
    rows.push({ list, create_microdollars: units * unit + 395 * day, replace_a_day_later_microdollars: units * unit + day });
  }
  ctx.show('table', rows);
}
