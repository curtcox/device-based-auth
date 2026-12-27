/** Pricing page: live price table and a monthly cost calculator from /api/public/config. */
import { api } from './api.js';
import { getConfig } from './auth.js';
import { h, $, replace, usd, money, num, table } from './html.js';
import { EVERYDAY, OPERATIONS, FREE } from './prices.js';
import { errorNotice } from './errors.js';

/** One table of prices. `missing` are the operations this server does not offer yet. */
const priceTable = (id, rows, missing = new Set()) => table(['Operation', 'Price', 'Worst-case cost', 'Floor'], rows.map(row => {
  const { label, detail } = OPERATIONS[row.op];
  return [
    [h('strong', {}, label), missing.has(row.op) ? [' ', h('span', { class: 'badge' }, 'Not offered yet')] : null, h('div', { class: 'small muted' }, detail)],
    h('span', { dataset: { op: row.op } }, money(row.price_microdollars)),
    money(row.worst_case_cost_microdollars),
    money(row.floor_microdollars)
  ];
}), { id });

/** The operations behind features that are off here. When the service cannot say, none is marked. */
async function notOffered() {
  const { flags } = await api('/api/v1/providers', { auth: false }).catch(() => ({ flags: null }));
  if (!flags) return new Set();
  const on = new Set(flags.filter(flag => flag.enabled).map(flag => flag.id));
  return new Set(Object.entries(OPERATIONS).filter(([, { needs }]) => needs && !needs.some(id => on.has(id))).map(([op]) => op));
}

/** Monthly line items for the calculator. */
function estimate(prices, input) {
  const renewalsPerDevice = input.lifetime > 0 ? 30 / (input.lifetime * 2 / 3) : 0;
  const lines = [
    ['issue', 'New enrollments', input.issues],
    ['renew', `Renewals (${renewalsPerDevice.toFixed(2)} per device)`, Math.round(input.devices * renewalsPerDevice)],
    ['decision', 'Online decisions', input.decisions],
    ['token', 'Access-token exchanges', input.tokens],
    ['read', 'API-key reads', input.reads],
    ['login', 'Sign-ins', input.logins]
  ].map(([op, label, count]) => ({ op, label, count, unit: prices[op], subtotal: count * prices[op] }));
  return { lines, total: lines.reduce((sum, line) => sum + line.subtotal, 0) };
}

async function main() {
  let config;
  try { config = await getConfig(); } catch (error) { replace($('#price-table'), errorNotice(error, 'Prices could not be loaded: ')); return; }
  const minimumCents = config.minimum_deposit_cents;
  $('#min-deposit').textContent = usd(minimumCents * 10000);
  $('#fee-credit').textContent = usd(minimumCents * 10000);
  // What the smallest deposit costs, as sign-up quotes it. The line stays hidden if tally can't be asked.
  api('/api/v1/signup?dry_run=1', { method: 'POST', auth: false, body: { credit_cents: minimumCents } }).then(q => {
    $('#fee-total').textContent = usd(q.total_cents * 10000);
    $('#fee-parts').textContent = `${usd(q.card_cost_cents * 10000)} card cost${q.topup_fee_cents ? ` and ${usd(q.topup_fee_cents * 10000)} tally fee` : ''}`;
    $('#fee-example').hidden = false;
  }).catch(() => {});
  const rows = new Map(config.price_table.map(row => [row.op, row]));
  const rest = Object.keys(OPERATIONS).filter(op => !(op in EVERYDAY)).map(op => rows.get(op));
  const more = missing => priceTable('more-prices', rest, missing);
  const less = h('details', {}, h('summary', {}, `Everything else (${rest.length} more prices)`), more());
  replace($('#price-table'), priceTable('prices', Object.keys(EVERYDAY).map(op => rows.get(op))), less);
  notOffered().then(missing => { if (missing.size) less.lastChild.replaceWith(more(missing)); });
  replace($('#free-table'), table(['What', 'Why it is free'], FREE.map(([what, why]) => [h('strong', {}, what), why])));
  const form = $('#calculator-form');
  const calculate = () => {
    const read = name => Math.max(0, Number(form.elements[name].value) || 0);
    const { lines, total } = estimate(config.prices, { devices: read('devices'), lifetime: read('lifetime'), issues: read('issues'), decisions: read('decisions'), tokens: read('tokens'), reads: read('reads'), logins: read('logins') });
    const deposit = minimumCents * 10000;
    replace($('#calculator-result'),
      h('h3', {}, 'Estimated month'),
      table(['Item', 'Count', 'Each', 'Subtotal'], lines.filter(l => l.count > 0).map(l => [l.label, num(l.count), usd(l.unit), usd(l.subtotal)])),
      h('p', {}, h('strong', {}, 'Total: ', h('span', { id: 'calculator-total' }, money(total)))),
      h('p', { class: 'muted small' }, total > 0 ? `A ${usd(deposit)} deposit covers about ${num(Math.floor(deposit / total))} month${Math.floor(deposit / total) === 1 ? '' : 's'} like this.` : 'Nothing billable: offline verification is free.'));
  };
  form.addEventListener('input', calculate);
  calculate();
}
main();
