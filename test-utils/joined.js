/** Sibling stub: real signed tokens in, bounded account summaries out. */
export function joinedSummary(site, balance = 1000000) {
  return { site, account: 'linked_account', handle: site === 'subetha.us' ? 'alice' : null, status: 'active', balance_microdollars: balance, held_microdollars: 0,
    spent_today_microdollars: 100, spent_month_microdollars: 1000, caps: { daily_microdollars: null, monthly_microdollars: 5000000 },
    refundable: site !== 'hashbin.org', links: {}, as_of: new Date(Date.now()).toISOString() };
}
