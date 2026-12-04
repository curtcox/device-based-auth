// why: The same policy, written in each host's own format; paste the response into that host's tool configuration.
export async function run(ctx) {
  const rows = [];
  for (const host of ['responses', 'codex', 'foundry', 'adk']) {
    const response = await ctx.fetch(`${ctx.sites.dba}/api/v1/gateway/policy?host=${host}`);
    const policy = await response.json();
    const fields = Object.keys(policy).filter(key => key !== 'host');
    rows.push({ host, fields: fields.join(', '), note: policy.note || '' });
  }
  ctx.show('table', rows);
  ctx.log('Codex, Foundry and ADK leave destructive tools out unless you add them yourself.');
}
