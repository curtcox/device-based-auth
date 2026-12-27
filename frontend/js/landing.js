import { getConfig } from './auth.js';
import { h, replace, usd, num } from './html.js';
import { EVERYDAY } from './prices.js';

/** Fill the landing page's list of everyday prices from the live configuration; the pricing page has all. */
async function main() {
  const target = document.getElementById('live-prices');
  try {
    const config = await getConfig();
    replace(target, Object.entries(EVERYDAY).map(([op, { label }]) => [op, label, config.prices[op]]).map(([op, label, micro]) => h('li', { dataset: { op } },
      h('strong', {}, label), ': ', h('span', { class: 'price' }, usd(micro)), h('span', { class: 'muted small' }, ` (${num(micro)} µ$)`))),
    h('li', {}, h('strong', {}, 'Offline verification'), ': ', h('span', { class: 'price' }, 'free')));
    const minimum = document.getElementById('minimum-deposit');
    if (minimum) minimum.textContent = usd(config.minimum_deposit_cents * 10000);
  } catch (error) {
    replace(target, h('li', { class: 'muted' }, `Prices could not be loaded: ${error.message}`));
  }
}
main();
