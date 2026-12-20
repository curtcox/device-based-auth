// Builds frontend/llms-full.txt: llms.txt plus every API route and the conventions, in one
// plain-text file an agent can read in one fetch; and, split off so the route list has room to
// grow, frontend/llms-credential.txt (the credential format), frontend/llms-evaluation.txt (the
// grant evaluation rules) and frontend/llms-pricing.txt (the pricing sheet).
// Everything comes from files that are already the source of truth, so it cannot say anything
// they do not. scripts/llms-full.test.js fails on drift; `npm run docs:generate` rewrites it.
import { readFileSync } from 'node:fs';
import { API_ROUTES } from '../src/index.js';
import { openapi } from '../src/services/openapi.js';

const SOURCES = [['spec/conventions.md', 'Building across sites: shared conventions']];
const CREDENTIAL = 'spec/credential.md';
const PRICING = 'docs/business/pricing.md';
const EVALUATION = 'spec/evaluation.md';

/** Every route as "METHOD /path — access — summary", grouped in route-table order (deduplicating identical shared summaries). */
function routeList() {
  const spec = openapi(API_ROUTES);
  const lines = [];
  const seen = new Map();
  for (const [path, operations] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(operations)) {
      const label = `${method.toUpperCase()} ${path}`;
      const prior = op.summary.length > 80 ? seen.get(op.summary) : null;
      if (prior) {
        lines.push(`- \`${label}\` (${op['x-access']}): See \`${prior}\`.`);
      } else {
        if (op.summary.length > 80) seen.set(op.summary, label);
        lines.push(`- \`${label}\` (${op['x-access']}): ${op.summary}`);
      }
    }
  }
  return lines.join('\n');
}

/** Relative links in the included files would point nowhere once inlined; point them at GitHub. */
function absoluteLinks(text, file) {
  const dir = file.split('/').slice(0, -1).join('/');
  return text.replace(/\]\((?!https?:|#|mailto:)([^)]+)\)/g, (_, target) => {
    const parts = `${dir}/${target}`.split('/'); const out = [];
    for (const part of parts) { if (part === '..') out.pop(); else if (part !== '.' && part !== '') out.push(part); }
    return `](https://github.com/curtcox/device-based-auth/blob/main/${out.join('/')})`;
  });
}

/** The whole file as a string. `read` is injectable for tests. */
export function buildLlmsFull(read = path => readFileSync(path, 'utf8')) {
  const parts = [
    read('frontend/llms.txt').trimEnd(),
    '',
    '---',
    '',
    '# Every API route',
    '',
    'Access: PUBLIC needs nothing; SESSION is the dashboard (Clerk session or a DBA browser credential); DEVICE is a device credential + DPoP proof; a scope means an API key with it (or a session, or a device credential holding dba:<scope>). Full schemas: https://devicebasedauth.org/openapi.json',
    '',
    routeList()
  ];
  for (const [file, title] of SOURCES) {
    parts.push('', '---', '', `<!-- ${title}: from ${file} -->`, '', absoluteLinks(read(file).trimEnd(), file));
  }
  parts.push('', '---', '', 'Credential format: https://devicebasedauth.org/llms-credential.txt');
  parts.push('', 'Grant evaluation rules: https://devicebasedauth.org/llms-evaluation.txt');
  parts.push('', 'Prices, worst-case costs and why: https://devicebasedauth.org/llms-pricing.txt');
  return `${parts.join('\n')}\n`;
}

/** frontend/llms-credential.txt: the credential format with absolute links. */
export function buildLlmsCredential(read = path => readFileSync(path, 'utf8')) {
  return `<!-- Credential format: from ${CREDENTIAL} -->\n\n${absoluteLinks(read(CREDENTIAL).trimEnd(), CREDENTIAL)}\n`;
}

/** frontend/llms-evaluation.txt: the grant evaluation rules with absolute links. */
export function buildLlmsEvaluation(read = path => readFileSync(path, 'utf8')) {
  return `<!-- Grant evaluation: from ${EVALUATION} -->\n\n${absoluteLinks(read(EVALUATION).trimEnd(), EVALUATION)}\n`;
}

/** frontend/llms-pricing.txt: the pricing sheet with absolute links. */
export function buildLlmsPricing(read = path => readFileSync(path, 'utf8')) {
  return `<!-- Prices and why: from ${PRICING} -->\n\n${absoluteLinks(read(PRICING).trimEnd(), PRICING)}\n`;
}
