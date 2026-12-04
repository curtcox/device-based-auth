// why: Inspect evaluates the credential's own grants for a request you describe. Change the times, addresses or actions.
const TUESDAY_10_UTC = Date.UTC(2026, 11, 1, 10, 0) / 1000;
const SATURDAY_10_UTC = Date.UTC(2026, 11, 5, 10, 0) / 1000;
const TUESDAY_20_UTC = Date.UTC(2026, 11, 1, 20, 0) / 1000;

export async function run(ctx) {
  const requests = [
    { label: 'read credentials, any time', action: 'dba:credentials:read', now: SATURDAY_10_UTC },
    { label: 'read audiences, Tuesday 10:00, office network', action: 'dba:audiences:read', now: TUESDAY_10_UTC, ip: '203.0.113.7' },
    { label: 'read audiences, Saturday 10:00, office network', action: 'dba:audiences:read', now: SATURDAY_10_UTC, ip: '203.0.113.7' },
    { label: 'read audiences, Tuesday 20:00, office network', action: 'dba:audiences:read', now: TUESDAY_20_UTC, ip: '203.0.113.7' },
    { label: 'read audiences, Tuesday 10:00, another network', action: 'dba:audiences:read', now: TUESDAY_10_UTC, ip: '198.51.100.9' },
    { label: 'revoke credentials', action: 'dba:credentials:revoke', now: TUESDAY_10_UTC, ip: '203.0.113.7' }
  ];
  const rows = [];
  for (const request of requests) {
    const check = { action: request.action, now: request.now, ...(request.ip ? { location: { network: { ip: request.ip } } } : {}) };
    const response = await ctx.fetch(`${ctx.sites.dba}/api/v1/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: ctx.dba.credential, audience: 'devicebasedauth.org', check })
    });
    const { evaluation } = await response.json();
    // One list of reasons per grant: the request is allowed when any grant has none.
    rows.push({ request: request.label, result: evaluation.allow ? 'ALLOW' : 'DENY', reasons: evaluation.allow ? '' : evaluation.reasons.map((list, index) => `grant ${index}: ${list.join(', ')}`).join('; ') });
  }
  ctx.show('table', rows);
}
