/**
 * The monthly totals behind GET /api/v1/books (src/services/books.js), kept by SafetyDO beside the
 * cost reports it already holds: what tally settled for this service, and the infrastructure cost
 * measured for each day. Totals only: no account, device or payment reaches this object.
 */
const monthKey = period => `books:${period}`;

async function update(storage, period, change) {
  const row = (await storage.get(monthKey(period))) ?? { revenue_microdollars: 0, cost_days: {} };
  change(row);
  await storage.put(monthKey(period), row);
}

/** Add one settlement's accepted amount to the month it settled in. */
export async function addRevenue(storage, { amount }, now = Date.now()) {
  if (!Number.isSafeInteger(amount) || amount <= 0) return {};
  await update(storage, new Date(now).toISOString().slice(0, 7), row => { row.revenue_microdollars += amount; });
  return {};
}

/** Keep a day's measured cost; measuring the day again replaces it. */
export async function addMeasuredDay(storage, { day, observed_microdollars: cost }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day ?? '') || !Number.isSafeInteger(cost)) return;
  await update(storage, day.slice(0, 7), row => { row.cost_days[day.slice(8)] = cost; });
}

/** The newest `limit` months, oldest first. */
export async function listBooks(storage, { limit = 12 } = {}) {
  const rows = await storage.list({ prefix: 'books:', reverse: true, limit });
  return { months: [...rows].map(([key, row]) => ({ period: key.slice('books:'.length), revenue_microdollars: row.revenue_microdollars, metered_costs_microdollars: Object.values(row.cost_days).reduce((sum, cost) => sum + cost, 0), days_measured: Object.keys(row.cost_days).length })).sort((a, b) => a.period.localeCompare(b.period)) };
}
