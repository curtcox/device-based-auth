// why: Group the tools by permission so you can see what an agent may do without a person.
export async function run(ctx) {
  const byMode = {};
  for (const [tool, mode] of Object.entries(ctx.state.managedAgents.tools)) (byMode[mode] ||= []).push(tool);
  ctx.show('table', Object.entries(byMode).map(([mode, tools]) => ({ permission: mode, tools: tools.length, examples: tools.slice(0, 4).join(', ') })));
  ctx.log('always_ask covers tools that change or delete something; auto tools cost money, so the gateway quotes them before they run.');
}
