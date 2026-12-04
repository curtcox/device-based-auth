// why: An AI client starts with initialize and tools/list; the annotations tell it which tools need the user's confirmation.
export async function run(ctx) {
  const mcp = async (method, params) => {
    const response = await ctx.fetch(`${ctx.sites.dba}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const message = await response.json();
    if (message.error) throw new Error(`${method}: ${message.error.message}`);
    return message.result;
  };
  const { serverInfo, capabilities } = await mcp('initialize', {});
  ctx.log(`Server ${serverInfo.name}, offers ${Object.keys(capabilities).join(' and ')}`);
  const { tools } = await mcp('tools/list');
  ctx.show('table', tools.map(tool => ({ tool: tool.name, 'read only': tool.annotations.readOnlyHint ? 'yes' : 'no', destructive: tool.annotations.destructiveHint ? 'yes' : 'no' })));
}
