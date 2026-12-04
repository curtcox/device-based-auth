// why: docs_search answers from the same index as the search box on these pages; exact error codes and API paths rank first.
export async function run(ctx) {
  const mcp = async (method, params) => {
    const response = await ctx.fetch(`${ctx.sites.dba}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const message = await response.json();
    if (message.error) throw new Error(`${method}: ${message.error.message}`);
    return message.result;
  };
  const result = await mcp('tools/call', { name: 'docs_search', arguments: { query: 'insufficient_balance', limit: 1 } });
  const { results } = JSON.parse(result.content[0].text);
  ctx.show('table', results.map(entry => ({ id: entry.id, kind: entry.kind, title: entry.title })));
}
