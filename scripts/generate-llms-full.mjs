// Writes frontend/llms-full.txt and frontend/llms-pricing.txt (see scripts/llms-full.mjs).
import { writeFileSync } from 'node:fs';
import { buildLlmsFull, buildLlmsPricing } from './llms-full.mjs';
writeFileSync('frontend/llms-full.txt', buildLlmsFull());
console.log('wrote frontend/llms-full.txt');
writeFileSync('frontend/llms-pricing.txt', buildLlmsPricing());
console.log('wrote frontend/llms-pricing.txt');
