// why: Creating a CA and uploading its signed certificate each prepay a year of its record; device certificates cost the token price, with or without your CA.
export async function run(ctx) {
  ctx.log(`This account has ${ctx.state.cas.items.length} certificate authorit${ctx.state.cas.items.length === 1 ? 'y' : 'ies'}`);
  const quote = async op => (await (await ctx.fetch(`${ctx.sites.dba}/api/v1/quote?op=${op}`)).json()).quote_microdollars;
  const create = await quote('ca_create'); const upload = await quote('ca_upload'); const certificate = await quote('token');
  const rows = [];
  for (const devices of [10, 1000]) {
    // Each device renews its hourly certificate around the clock for a year.
    const certificates = devices * 24 * 365;
    rows.push({ devices, first_year_ca_microdollars: create + upload, certificates_a_year: certificates, certificates_microdollars: certificates * certificate });
  }
  ctx.show('table', rows);
}
