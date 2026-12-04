// why: Only the label travels to the dashboard. The secret is made there, shown to you once, and never sent to the runner.
export async function run(ctx) {
  ctx.state.label = 'Docs example authenticator';
  ctx.log(`Gate label: ${ctx.state.label}`);
}
