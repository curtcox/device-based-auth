// why: Plain reads of the three documents; change the columns to see other fields.
export async function run(ctx) {
  ctx.show('table', ctx.state.sites.sites.map(site => ({ name: site.name, namespace: site.namespace, origin: site.origin, mcp: site.mcp_url || '' })));
  const firstParty = ctx.state.audiences.items.filter(audience => audience.first_party).map(audience => audience.name);
  ctx.log(`${ctx.state.audiences.items.length} audiences, ${firstParty.length} first-party: ${firstParty.join(', ')}`);
  ctx.show('table', ctx.state.keys.keys.map(key => ({ kid: key.kid, kty: key.kty, crv: key.crv || '', alg: key.alg || '', use: key.use || '' })));
}
