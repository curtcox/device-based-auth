// Writes compact frontend/openapi.json from API_ROUTES; shared schemas stay within the size limit.
// src/services/openapi.test.js fails on semantic drift.
import { writeFileSync } from 'node:fs';
import { API_ROUTES } from '../src/index.js';
import { openapi } from '../src/services/openapi.js';
writeFileSync('frontend/openapi.json', JSON.stringify(openapi(API_ROUTES)) + '\n');
console.log('wrote frontend/openapi.json');
