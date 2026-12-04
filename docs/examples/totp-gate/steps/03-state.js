// why: A new authenticator gate waits until its first code proves the app holds the secret; only then can a grant require it.
export async function run(ctx) {
  const gate = ctx.state.gates.items.find(item => item.kind === 'totp' && item.label === ctx.state.label);
  if (!gate) throw new Error(`No authenticator gate named "${ctx.state.label}" yet: add it on the dashboard, then run again`);
  ctx.show('table', [{ id: gate.id, kind: gate.kind, label: gate.label, state: gate.state }]);
  ctx.log(gate.state === 'active' ? 'Active: require it from a grant with require.gates.' : 'Waiting for its first code: finish it on the Gates page.');
  ctx.log(`Secret in this response: ${JSON.stringify(gate).includes('secret') ? 'yes' : 'no'}`);
}
