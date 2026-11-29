/** Explicit local-only fixtures. These balances are fictional and never contact real siblings. */
export function localJoinedSummary(account, url) {
  const site = new URL(url).hostname;
  const balances = { 'hashbin.org': 1000000, 'cronly.org': 2000000, 'subetha.us': 3000000 };
  return Response.json({ site, account: `local-${account}`, handle: null, status: 'active', balance_microdollars: balances[site], held_microdollars: 0,
    spent_today_microdollars: 0, spent_month_microdollars: 0, caps: { daily_microdollars: null, monthly_microdollars: null }, refundable: false, as_of: new Date().toISOString() });
}
