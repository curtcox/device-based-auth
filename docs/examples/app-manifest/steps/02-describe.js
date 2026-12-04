// why: The approval page shows exactly this: who asks, from which origin, each site's actions and budget, and the price of approving.
export async function run(ctx) {
  const response = await ctx.fetch(`${ctx.sites.dba}/api/v1/enrollments/describe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ request: ctx.state.started.request })
  });
  const described = await response.json();
  ctx.log(`${described.manifest.name} from ${described.requested_by}: "${described.manifest.purpose}"`);
  ctx.show('table', described.manifest.grants.map(grant => ({ site: grant.aud, actions: grant.actions.join(', '), resources: (grant.resources || ['any']).join(', '), 'budget a month': `$${grant.budget_usd_per_month}` })));
  ctx.log(`Approving costs ${described.price_microdollars} µ$ (the credential and the first budget check); each later check costs ${described.budget_check_price_microdollars} µ$. The owner may narrow the actions and lower the budgets.`);
}
