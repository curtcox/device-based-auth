/** Pricing page: live price table and a monthly cost calculator from /api/public/config. */
import { api } from './api.js';
import { getConfig } from './auth.js';
import { h, $, replace, usd, money, num, table } from './html.js';
import { OPERATIONS, FREE } from './prices.js';
import { errorNotice } from './errors.js';

/** Monthly line items for the calculator. */
export function estimate(prices, input) {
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
  replace($('#price-table'), table(['Operation', 'Price', 'Worst-case cost', 'Floor'], config.price_table.map(row => [
    [h('strong', {}, OPERATIONS[row.op]?.label || row.op), h('div', { class: 'small muted' }, OPERATIONS[row.op]?.detail || '')],
    h('span', { dataset: { op: row.op } }, money(row.price_microdollars)),
    money(row.worst_case_cost_microdollars),
    money(row.floor_microdollars)
  ]), { id: 'prices' }));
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
