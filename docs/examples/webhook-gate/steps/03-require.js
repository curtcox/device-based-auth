// why: A gate is only asked when a grant (or an audience policy) requires it; this prints the grant to copy.
export async function run(ctx) {
  const gate = ctx.state.gates.items.find(item => item.kind === 'webhook' && item.label === ctx.state.gate.label);
  if (!gate) throw new Error(`No approval service named "${ctx.state.gate.label}" yet: add it on the dashboard, then run again`);
  ctx.show('table', [{ id: gate.id, kind: gate.kind, label: gate.label, url: gate.url }]);
  ctx.show('json', [{ actions: ['hashbin:content:write'], require: { gates: [{ any: [gate.id], timeout_s: 300, on_timeout: 'deny' }] } }]);
  ctx.log('Test it from the Gates page: devicebasedauth.org sends your service a signed gate.test message.');
}
