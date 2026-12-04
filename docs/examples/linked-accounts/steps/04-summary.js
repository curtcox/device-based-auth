// why: An empty account shows the shape; on yours, each linked account and gate appears here.
export async function run(ctx) {
  const { identities, memberships, signInGates } = ctx.state;
  if (identities.items.length) ctx.show('table', identities.items.map(i => ({ provider: i.provider, kind: i.kind, subject: i.subject, shown_as: i.display || '' })));
  else ctx.log('No linked accounts: sign in with GitHub, Google, Microsoft, Claude or ChatGPT on the dashboard to link one.');
  ctx.log(`${memberships.items.length} memberships from linked accounts.`);
  const audiences = Object.keys(signInGates.audiences);
  ctx.log(`Sign-in gates: default ${signInGates.default ?? 'none'}, dashboard ${signInGates.dashboard ?? 'none'}, ${audiences.length} audiences with their own${audiences.length ? ` (${audiences.join(', ')})` : ''}.`);
}
