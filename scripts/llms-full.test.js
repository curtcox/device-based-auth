import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildLlmsFull, buildLlmsEvaluation, buildLlmsPricing } from './llms-full.mjs';
import { API_ROUTES } from '../src/index.js';

it('matches the checked-in frontend/llms-full.txt (npm run docs:generate)', () => {
  expect(readFileSync('frontend/llms-full.txt', 'utf8')).toBe(buildLlmsFull());
  expect(readFileSync('frontend/llms-evaluation.txt', 'utf8')).toBe(buildLlmsEvaluation());
  expect(readFileSync('frontend/llms-pricing.txt', 'utf8')).toBe(buildLlmsPricing());
});

it('lists every public route and inlines the spec and prices with absolute links', () => {
  const text = buildLlmsFull();
  for (const route of API_ROUTES.filter(r => !r.path.startsWith('/webhooks/'))) {
    expect(text, `${route.method} ${route.path}`).toContain(`\`${route.method} ${route.path.replace(/[:*]([a-z_]+)/g, '{$1}')}\``);
  }
  expect(text).toContain('<!-- Credential format: from spec/credential.md -->');
  expect(text).toContain('https://devicebasedauth.org/llms-pricing.txt');
  expect(text).toContain('https://devicebasedauth.org/llms-evaluation.txt');
  expect(buildLlmsEvaluation()).toContain('<!-- Grant evaluation: from spec/evaluation.md -->');
  expect(buildLlmsEvaluation()).not.toMatch(/\]\((?!https?:|#|mailto:)/);
  expect(text).not.toMatch(/\]\((?!https?:|#|mailto:)/);
  const pricing = buildLlmsPricing();
  expect(pricing).toContain('<!-- Prices and why: from docs/business/pricing.md -->');
  expect(pricing).not.toMatch(/\]\((?!https?:|#|mailto:)/);
});
