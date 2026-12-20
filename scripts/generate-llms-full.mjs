// Writes frontend/llms-full.txt, frontend/llms-credential.txt, frontend/llms-evaluation.txt and frontend/llms-pricing.txt (see scripts/llms-full.mjs).
import { writeFileSync } from 'node:fs';
import { buildLlmsFull, buildLlmsCredential, buildLlmsEvaluation, buildLlmsPricing } from './llms-full.mjs';
writeFileSync('frontend/llms-full.txt', buildLlmsFull());
console.log('wrote frontend/llms-full.txt');
writeFileSync('frontend/llms-credential.txt', buildLlmsCredential());
console.log('wrote frontend/llms-credential.txt');
writeFileSync('frontend/llms-evaluation.txt', buildLlmsEvaluation());
console.log('wrote frontend/llms-evaluation.txt');
writeFileSync('frontend/llms-pricing.txt', buildLlmsPricing());
console.log('wrote frontend/llms-pricing.txt');
