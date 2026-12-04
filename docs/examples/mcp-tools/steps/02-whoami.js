// why: A tool call runs the ordinary API with the caller's own credential, so the answer is the same as GET /api/v1/whoami.
export async function run(ctx) {
  const mcp = async (method, params) => {
    const response = await ctx.fetch(`${ctx.sites.dba}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const message = await response.json();
    if (message.error) throw new Error(`${method}: ${message.error.message}`);
    return message.result;
  };
  const result = await mcp('tools/call', { name: 'whoami', arguments: {} });
  const me = JSON.parse(result.content[0].text);
  ctx.log(`isError: ${result.isError}; credential for ${me.aud.join(', ')}`);
  for (const line of me.descriptions) ctx.log(`- ${line}`);
}
