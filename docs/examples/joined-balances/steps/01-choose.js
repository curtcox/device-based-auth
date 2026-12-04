// why: Each sibling account must already be linked to devicebasedauth.org (sign in there with it once). Leave out a site to keep its balance private.
export async function run(ctx) {
  ctx.state.sites = ['hashbin.org', 'cronly.org', 'subetha.us'];
  ctx.log(`Share balances from: ${ctx.state.sites.join(', ')}`);
}
