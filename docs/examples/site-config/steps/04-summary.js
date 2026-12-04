// why: The fields a client keeps; prices are in the config too, but read them with a quote (see the quote-table example) so they are always current.
export async function run(ctx) {
  const { health, config, site } = ctx.state;
  ctx.log(`${health.status} on ${health.environment}, commit ${health.git_sha}`);
  ctx.show('table', [
    { field: 'issuer', value: config.issuer },
    { field: 'audience', value: config.audience },
    { field: 'status lists', value: config.status_origin }
  ]);
  ctx.show('table', ['openapi_url', 'llms_url', 'mcp_url', 'link_url', 'deposit_url', 'events_jwks_url'].map(key => ({ key, url: site[key] })));
}
