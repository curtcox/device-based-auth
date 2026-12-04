// why: evaluate_grants runs the verifiers' own evaluator offline: an agent can check a grant before asking for it.
export async function run(ctx) {
  const mcp = async (method, params) => {
    const response = await ctx.fetch(`${ctx.sites.dba}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const message = await response.json();
    if (message.error) throw new Error(`${method}: ${message.error.message}`);
    return message.result;
  };
  const grants = [{ actions: ['hashbin:content:write'], when: { tz: 'UTC', windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '09:00', to: '17:00' }] } }];
  const rows = [];
  let description;
  for (const [label, now] of [['Wednesday 10:00 UTC', Date.UTC(2026, 11, 2, 10) / 1000], ['Saturday 10:00 UTC', Date.UTC(2026, 11, 5, 10) / 1000]]) {
    const result = await mcp('tools/call', { name: 'evaluate_grants', arguments: { grants: JSON.stringify(grants), action: 'hashbin:content:write', now } });
    const answer = JSON.parse(result.content[0].text);
    description = answer.descriptions[0];
    rows.push({ when: label, result: answer.allow ? 'ALLOW' : 'DENY', reasons: answer.allow ? '' : answer.reasons[0].join(', ') });
  }
  ctx.show('table', rows);
  ctx.log(`The grant in words: ${description}`);
}
