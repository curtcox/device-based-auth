// why: Inspect is public and free: anyone may ask what a credential allows. Try other actions.
export async function run(ctx) {
  for (const action of ['dba:credentials:read', 'dba:credentials:revoke']) {
    const response = await ctx.fetch(`${ctx.sites.dba}/api/v1/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: ctx.dba.credential, audience: 'devicebasedauth.org', check: { action } })
    });
    const { evaluation } = await response.json();
    ctx.log(`${evaluation?.allow ? 'ALLOW' : 'DENY '} ${action}${evaluation?.allow ? '' : `  reasons: ${JSON.stringify(evaluation?.reasons)}`}`);
  }
}
