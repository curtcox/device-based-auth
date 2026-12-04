// why: Only the label travels to the dashboard; you pick the device there (your phone, or a machine running the CLI).
export async function run(ctx) {
  ctx.state.label = 'Docs example device gate';
  const answers = ctx.state.whoami.grants.some(grant => grant.actions.some(action => action === 'dba:approvals:answer' || action === 'dba:*' || action === '*'));
  ctx.log(`Gate label: ${ctx.state.label}. The runner's credential ${answers ? 'could' : 'cannot'} answer gate requests.`);
}
