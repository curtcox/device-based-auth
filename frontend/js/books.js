/** The public books page: monthly totals and the reserve target from /api/v1/books. */
import { h, $, replace, usd, table } from './html.js';
import { errorNotice } from './errors.js';

// Amounts and months stay on one line on a phone; the table scrolls instead.
const whole = text => h('span', { class: 'nowrap' }, text);
const percent = share => share === null ? '—' : `${Math.round(share * 100)}%`;

async function main() {
  let books;
  try {
    const response = await fetch('/api/v1/books');
    if (!response.ok) throw new Error(`the service answered ${response.status}`);
    books = await response.json();
  } catch (error) { replace($('#months'), errorNotice(error, 'The books could not be loaded: ')); return; }
  replace($('#months'), books.months.length
    ? table(['Month', 'Revenue', 'Kept after refunds', 'Measured costs', 'Days measured', 'Fixed costs', 'Surplus', 'Margin'], [...books.months].reverse().map(m => [
      m.period, usd(m.revenue_microdollars), usd(m.revenue_kept_microdollars), usd(m.metered_costs_microdollars), String(m.days_measured), usd(m.fixed_costs_microdollars), usd(m.surplus_microdollars), percent(m.margin)
    ].map(whole)))
    : h('p', { class: 'muted' }, 'Nothing recorded yet.'));
  const { reserve } = books;
  replace($('#reserve'), table(['Part', 'Amount'], [
    ['Twelve months of fixed costs', usd(reserve.fixed_costs_12_months_microdollars)],
    ['Work customers have prepaid and may still use (the most it could be)', usd(reserve.prepaid_obligations_microdollars)],
    ['Chargebacks (tally takes the payments and keeps this buffer)', usd(reserve.chargeback_buffer_microdollars)],
    ['Incidents and bill spikes (the yearly loss budget)', usd(reserve.incident_buffer_microdollars)],
    [h('strong', {}, 'Target'), h('strong', {}, usd(reserve.target_microdollars))],
    ['Held', reserve.held ? `${usd(reserve.held.microdollars)}, confirmed ${reserve.held.confirmed_on}` : 'Not confirmed yet']
  ]));
}
main();
