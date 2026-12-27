// @vitest-environment jsdom
// Every price has a name people can read, and the pricing page says which ones this server does not offer.
import { afterEach, expect, it, vi } from 'vitest';
import { closePage, openPage, refuse, shown } from '../../test-utils/page.js';
import { FLAGS } from '../../src/providers/registry.js';
import { PRICES, priceTable } from '../../src/utils/pricing.js';
import { OPERATIONS } from './prices.js';

afterEach(closePage);

it('names every priced operation, and no other', () => {
  expect(Object.keys(OPERATIONS).sort()).toEqual(Object.keys(PRICES).sort());
  for (const { label, detail } of Object.values(OPERATIONS)) { expect(label).toMatch(/^[A-Z]/); expect(detail).toMatch(/\.$/); }
});

it('names only flags there are', () => {
  const known = FLAGS.map(flag => flag.id);
  expect(Object.values(OPERATIONS).flatMap(({ needs = [] }) => needs).filter(id => !known.includes(id))).toEqual([]);
});

const row = op => shown(`#price-table [data-op="${op}"]`)?.closest('tr').textContent;
async function open(providers) {
  openPage({ at: '/pricing.html', answers: {
    'GET /api/public/config': { prices: PRICES, price_table: priceTable(), minimum_deposit_cents: 500 },
    'POST /api/v1/signup': { total_cents: 545, card_cost_cents: 45, topup_fee_cents: 0 }, 'GET /api/v1/providers': providers
  } });
  await import('./pricing.js');
  await vi.waitFor(() => expect(shown('#fee-example').hidden).toBe(false));
}

it('lists them all, and marks those whose feature is off', async () => {
  await open({ flags: [{ id: 'github_app', enabled: true }, { id: 'operator_payers', enabled: false }] });
  await vi.waitFor(() => expect(row('operator_tokens')).toContain('Not offered yet'));
  expect(row('provider_token')).not.toContain('Not offered yet');
  expect(row('export')).not.toContain('Not offered yet');
  expect(document.querySelectorAll('#price-table [data-op]')).toHaveLength(Object.keys(PRICES).length);
  expect(shown('#prices [data-op="issue"]')).toBeTruthy();
});

it('marks none when it cannot tell', async () => {
  await open(refuse(503, 'unavailable'));
  expect(shown('#price-table').textContent).not.toContain('Not offered yet');
});
