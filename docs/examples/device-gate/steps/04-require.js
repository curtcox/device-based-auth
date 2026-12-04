// why: A gate is only asked when a grant (or an audience policy) requires it; this prints the grant to copy.
export async function run(ctx) {
  const gate = ctx.state.gates.items.find(item => item.kind === 'dba-device' && item.label === ctx.state.label);
  if (!gate) throw new Error(`No device gate named "${ctx.state.label}" yet: add it on the dashboard, then run again`);
  ctx.show('table', [{ id: gate.id, kind: gate.kind, label: gate.label, state: gate.state }]);
  ctx.show('json', [{ actions: ['cronly:jobs:write'], require: { gates: [{ any: [gate.id], timeout_s: 120, on_timeout: 'deny' }] } }]);
  ctx.log('The chosen device sees each request with `dba approvals` (CLI) or list_gate_requests over MCP, and answers allow or deny.');
}
