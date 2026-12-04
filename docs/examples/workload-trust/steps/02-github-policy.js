// why: The body the owner posts once (on the dashboard or the API, with a recent sign-in) to trust one repository's main branch.
export async function run(ctx) {
  const existing = ctx.state.policies.items;
  ctx.log(existing.length ? `${existing.length} policies on this account` : 'No trust policies on this account yet.');
  const policy = {
    kind: 'github', name: 'publish from main',
    // GitHub's numeric ids survive a rename or transfer; a name would let a new owner of the name in.
    match: { repository_id: '123456789', repository_owner_id: '987654', ref: ['refs/heads/main'] },
    aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], token_lifetime_s: 900
  };
  ctx.show('json', policy);
  ctx.log('POST it to /api/v1/workload/trust-policies; creating one is billed as a trust change, and the owner is alerted.');
}
