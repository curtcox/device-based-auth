// why: Amounts are integer micro-dollars (1 µ$ = $0.000001): deposits are positive, charges negative.
export async function run(ctx) {
  const totals = {};
  for (const item of ctx.state.transactions.items) totals[item.kind] = (totals[item.kind] || 0) + item.amount_microdollars;
  ctx.show('table', Object.entries(totals).map(([kind, microdollars]) => ({ kind, 'µ$': microdollars, dollars: (microdollars / 1e6).toFixed(6) })));
  ctx.log(`${ctx.state.transactions.items.length} transactions${ctx.state.transactions.next_cursor ? ', more with ?cursor=' : ''}; reading them cost ${ctx.state.transactions.cost_microdollars} µ$.`);
  ctx.show('table', ctx.state.audit.items.map(event => ({ event: event.type, credential: event.cid || '', device: event.device_id || '' })));
}
