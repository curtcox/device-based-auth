/** Explicit local-only fixtures. These balances are fictional and never contact real siblings. */
export function localJoinedSummary(account, url) {
  const site = new URL(url).hostname;
  const balances = { 'hashbin.org': 1000000, 'cronly.org': 2000000, 'subetha.us': 3000000, 'tally.devicebasedauth.org': 0 };
  const credentials = new URL(url).searchParams.get('credentials')?.split(',') || [];
  return Response.json({ credential_spend_version: 1, credential_spend_month: new Date().toISOString().slice(0, 7), spent_month_by_credential: Object.fromEntries(credentials.map(cid => [cid, 0])), site, account: `local-${account}`, handle: site === 'subetha.us' ? 'local-handle' : null, status: 'active', balance_microdollars: balances[site], held_microdollars: 0,
    spent_today_microdollars: 0, spent_month_microdollars: 0, caps: { daily_microdollars: null, monthly_microdollars: null }, refundable: false, as_of: new Date().toISOString() });
}
