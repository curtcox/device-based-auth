// why: One row per vendor; "links" are set up on the vendor's side, "trust" lets the vendor's workloads get DBA credentials.
export async function run(ctx) {
  ctx.show('table', ctx.state.providers.providers.map(p => ({
    vendor: p.name,
    audience: p.audience ? `${p.audience.name} (${p.audience.actions.length} actions)` : '',
    models: p.models.join(', '),
    links: p.link_kinds.join(', '),
    trust: p.trust_kinds.join(', ')
  })));
}
