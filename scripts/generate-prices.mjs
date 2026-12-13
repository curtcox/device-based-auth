#!/usr/bin/env node
// Write pricing/prices.json from the cost model (PRINCIPLES.md §4.1.6, §4.2.3); --check only
// reports drift. scripts/generate-prices.test.js fails when the checked-in file is stale.
import { readFileSync, writeFileSync } from 'node:fs';
import { priceList } from '../src/utils/price-list.js';

const file = new URL('../pricing/prices.json', import.meta.url);
const text = `${JSON.stringify(priceList(), null, 2)}\n`;
if (process.argv.includes('--check')) {
  let current = '';
  try { current = readFileSync(file, 'utf8'); } catch { /* missing counts as drift */ }
  if (current !== text) { console.error('pricing/prices.json is stale: run node scripts/generate-prices.mjs'); process.exit(1); }
} else writeFileSync(file, text);
