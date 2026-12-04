// why: A verifier reports the client's address and its measured round-trip time; change them to see each reason code.
export async function run(ctx) {
  ctx.log(`Credential vocabulary version ${ctx.dba.payload.ver} (2 because a grant uses net)`);
  const requests = [
    { label: 'office IPv4, 12 ms', ip: '203.0.113.9', rtt_ms: 12 },
    { label: 'office IPv6, 5 ms', ip: '2001:db8::5', rtt_ms: 5 },
    { label: 'office IPv4, 80 ms (relayed or far away)', ip: '203.0.113.9', rtt_ms: 80 },
    { label: 'office IPv4, round trip not measured', ip: '203.0.113.9' },
    { label: 'another network, 12 ms', ip: '198.51.100.1', rtt_ms: 12 }
  ];
  const rows = [];
  for (const { label, ...network } of requests) {
    const response = await ctx.fetch(`${ctx.sites.dba}/api/v1/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: ctx.dba.credential, audience: 'devicebasedauth.org', check: { action: 'dba:audiences:read', location: { network } } })
    });
    const { evaluation } = await response.json();
    // Grant 0 never matches this action; grant 1 holds the net constraints.
    rows.push({ request: label, result: evaluation.allow ? 'ALLOW' : 'DENY', reasons: evaluation.allow ? '' : evaluation.reasons[1].join(', ') });
  }
  ctx.show('table', rows);
}
