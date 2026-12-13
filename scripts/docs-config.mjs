// devicebasedauth.org's docs-kit configuration (todo/interactive_docs.md DX1, DX2): where the
// sources are, how operations group into reference pages, and the page layout. Read by
// scripts/build-docs.mjs and scripts/build-docs.test.js.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { operationEntries, firstSentence, loadSiblingManifests, collectErrors, KIT_VERSION } from '../packages/docs-kit/node/index.mjs';
import { escapeHtml } from '../packages/docs-kit/src/escape.js';
import { makeId, slugOf } from '../packages/docs-kit/src/ids.js';
import { PRICES } from '../src/utils/pricing.js';
import { expandSummaries } from '../src/services/openapi.js';
import { OPERATIONS as PRICE_TEXT } from '../frontend/js/prices.js';
import { PROVIDERS } from '../src/providers/registry.js';
import { HELP } from '../packages/cli/commands/help.js';
import { ERROR_HINTS, PRICE_SUMMARIES, VENDORS, SYNONYMS } from './docs-config-text.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SITE = 'dba';
const ORIGIN = 'https://devicebasedauth.org';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

/** Reference pages: which first path segment goes on which page. */
export const REFERENCE_GROUPS = {
  discovery: { title: 'Discovery, keys and status', summary: 'Public discovery documents, issuer keys, status lists, configuration and quotes.' },
  account: { title: 'Account', summary: 'Your account, settings, API keys, history, deposits, sign-up and recovery.' },
  credentials: { title: 'Credentials', summary: 'Issue, list, inspect, renew, exchange and revoke credentials, and ask for decisions.' },
  enrollment: { title: 'Enrollment', summary: 'Device enrollment requests, approvals and fleet enrollment tokens.' },
  gates: { title: 'Gates and confirmations', summary: 'Gates, gate requests, step-ups, group invites and confirmations.' },
  audiences: { title: 'Audiences and sign-in', summary: 'Registered sites (audiences), OAuth clients, OpenID Connect sign-in, assertion issuers and address lists.' },
  joined: { title: 'Joined accounts', summary: 'Balances and events shared across the four sites, and composite app budgets.' },
  workload: { title: 'Workload credentials', summary: 'Trust policies and keyless credentials for CI jobs and cloud workloads.' },
  providers: { title: 'Provider links and brokers', summary: 'Vendor links, the model brokers, the gateway, agent keys and provenance.' },
  github: { title: 'GitHub', summary: 'The GitHub app: installations, repositories, team sync and webhooks.' },
  google: { title: 'Google', summary: 'Google Cloud links, Workspace directory and Vertex.' },
  microsoft: { title: 'Microsoft', summary: 'Azure and Entra links, directory sync and Foundry.' },
  mcp: { title: 'MCP', summary: 'The MCP server endpoints.' },
  dev: { title: 'Local development', summary: 'Routes that exist only on a local server (npm run dev:local).' }
};
const SEGMENTS = {
  discovery: ['.well-known', 'health', 'config', 'status', 'quote', 'dpop-nonce', 'public', 'ssf'],
  account: ['account', 'settings', 'keys', 'transactions', 'audit', 'payments', 'signup', 'recover', 'session', 'self', 'identities', 'push-subscriptions', 'memberships', 'devices', 'ema'],
  credentials: ['credentials', 'revoke-app', 'revoke-all', 'certificate', 'cas', 'token', 'whoami', 'inspect', 'authorize'],
  enrollment: ['enrollments', 'enrollment-tokens'],
  gates: ['gates', 'gate-requests', 'gate-links', 'step-ups', 'group-invites'],
  audiences: ['audiences', 'oauth-clients', 'assertion-issuers', 'oauth', 'address-lists'],
  joined: ['joined'], workload: ['workload'],
  providers: ['links', 'providers', 'openai', 'claude', 'gemini', 'azure', 'gateway', 'agent-keys', 'provenance'],
  github: ['github'], google: ['google'], microsoft: ['microsoft'], mcp: ['mcp'], dev: ['dev']
};
const GROUP_OF = Object.fromEntries(Object.entries(SEGMENTS).flatMap(([group, segments]) => segments.map(segment => [segment, group])));

/** The reference page an operation goes on. */
export function groupOf(path) {
  const parts = path.split('/').filter(Boolean);
  const segment = parts[0] === 'api' ? (parts[1] === 'public' ? 'public' : parts[2]) : parts[0];
  return GROUP_OF[segment] || 'discovery';
}

/** CLI command entries from `dba help`: usage lines and the first sentence describing each. */
export function cliEntries(commands) {
  const lines = HELP.split('\n');
  return commands.map(command => {
    const pattern = new RegExp(`^ {2}dba (?:[a-z-]+ \\| )?(?:status \\| )?${command.replace('-', '\\-')}(\\s|$)`);
    const usage = []; let summary = '';
    lines.forEach((line, index) => {
      if (!pattern.test(line)) return;
      usage.push(line.trim().split(/\s{3,}/)[0]);
      const inline = line.trim().split(/\s{3,}/)[1];
      const next = lines[index + 1]?.trim();
      if (!summary) summary = inline || (next && !next.startsWith('dba ') ? next : '');
    });
    return {
      id: makeId(SITE, 'cli', command), kind: 'cli', site: SITE, title: `dba ${command}`,
      summary: firstSentence(summary || `The dba ${command} command; see dba help.`), url: `/docs/api/cli.html#${command}`, status: 'stable',
      links: {}, _cli: 'dba', _render: { usage: usage.join('\n') }
    };
  });
}

const SITE_ORIGINS = { dba: 'https://devicebasedauth.org', hashbin: 'https://hashbin.org', cronly: 'https://cronly.org', subetha: 'https://subetha.us' };
export const RUNNER_ORIGIN = 'https://dba-run.dev';

/**
 * The runner site's options (packages/docs-kit/node/runner-site.mjs). Production by default;
 * scripts/serve-runner.mjs passes local origins.
 */
export function runnerSiteOptions({ runnerOrigin = RUNNER_ORIGIN, sites = SITE_ORIGINS, docsOrigins = Object.values(SITE_ORIGINS), extraOrigins = ['https://status.devicebasedauth.org'], dashboard = 'https://devicebasedauth.org/app.html' } = {}) {
  return {
    runnerOrigin, sites, docsOrigins, extraOrigins, dashboard, previewSites: SITE_ORIGINS, kit: KIT_VERSION,
    audiences: Object.fromEntries(Object.keys(sites).map(site => [site, new URL(SITE_ORIGINS[site]).host])),
    sdk: read('frontend/sdk/dba.js')
  };
}

/** Everything the build needs. */
export function docsConfig() {
  const openapi = expandSummaries(JSON.parse(read('frontend/openapi.json')));
  const priceEntries = Object.entries(PRICES).map(([op, microdollars]) => ({
    id: makeId(SITE, 'price', op), kind: 'price', site: SITE, title: PRICE_TEXT[op]?.label || PRICE_SUMMARIES[op]?.[0] || op,
    summary: firstSentence(PRICE_TEXT[op]?.detail || PRICE_SUMMARIES[op]?.[1] || `The ${op} price.`), url: `/docs/api/prices.html#${op}`,
    status: 'stable', microdollars, links: { see_also: [makeId(SITE, 'concept', 'microdollars')] }
  }));
  const operations = operationEntries(openapi, {
    site: SITE, group: path => groupOf(path),
    priceOf: op => (op['x-billable'] && Object.hasOwn(PRICES, op['x-billable']) ? { id: makeId(SITE, 'price', op['x-billable']), microdollars: PRICES[op['x-billable']] } : null)
  });
  const errors = [...collectErrors([`${ROOT}src`, `${ROOT}packages/verify/src`], ROOT).values()].sort((a, b) => a.code.localeCompare(b.code)).map(record => {
    const status = record.statuses.size ? Math.min(...record.statuses) : 400;
    return {
      id: makeId(SITE, 'error', record.code), kind: 'error', site: SITE, title: record.code,
      summary: firstSentence(ERROR_HINTS[record.code]?.summary || (record.messages[0] ? `For example: ${record.messages[0]}` : `Error ${record.code}.`)),
      url: `/docs/api/errors.html#${record.code}`, status: 'stable', http_status: status, links: {},
      _render: { hint: ERROR_HINTS[record.code]?.hint || (record.statuses.size > 1 ? `Returned with HTTP ${[...record.statuses].sort().join(', ')} depending on the route.` : '') }
    };
  });
  const catalog = JSON.parse(read('spec/tools/devicebasedauth.org.json'));
  const tools = catalog.tools.map(tool => ({
    id: makeId(SITE, 'tool', tool.name), kind: 'tool', site: SITE, title: tool.title || tool.name, summary: firstSentence(tool.description),
    url: `/docs/api/tools.html#${tool.name}`, status: 'stable', links: {}, _render: { annotations: tool.annotations }
  }));
  const commands = read('packages/cli/dba.js').match(/^const COMMANDS = \{([\s\S]*?)^\};/m)[1].match(/^ {2}'?([a-z-]+)'?:/gm).map(line => line.trim().replace(/['":]/g, '')).filter(name => name !== 'help');
  const vendors = VENDORS.map(([name, title, summary]) => ({
    id: makeId(SITE, 'vendor', name), kind: 'vendor', site: 'vendor', title: PROVIDERS[name]?.name || title, summary,
    url: `/docs/api/vendors.html#${name}`, status: 'stable', links: {}
  }));
  return {
    site: SITE, origin: ORIGIN, root: ROOT, outDir: 'frontend/docs', pagesDir: 'frontend/docs', conceptsDir: 'docs/concepts', examplesDir: 'docs/examples',
    siblingManifests: loadSiblingManifests(`${ROOT}docs/sibling-manifests`),
    openapi, referenceGroups: REFERENCE_GROUPS, synonyms: SYNONYMS,
    siblingOrigins: ['https://hashbin.org', 'https://cronly.org', 'https://subetha.us'],
    // The runner's own registrable domain (D38 Q1). Off until ops registers it and deploys
    // wrangler.runner.toml (docs/ops/docs-runner.md); local pages may point at a local runner.
    runner: { origin: RUNNER_ORIGIN, enabled: false },
    // The index of every entry is a file of its own: with it, llms-docs.txt outgrew its size limit.
    llmsDocs: { path: 'frontend/llms-docs.txt', name: 'devicebasedauth.org', index: { path: 'frontend/llms-docs-index.txt', url: '/llms-docs-index.txt' } },
    errorHinted: entry => Boolean(ERROR_HINTS[slugOf(entry.id)]),
    entries: [...operations, ...priceEntries, ...errors, ...tools, ...cliEntries(commands), ...vendors],
    pageUrl: file => (file === 'index.html' ? '/docs/' : `/docs/${file}`),
    tryIt: entry => `/tools/explorer.html#${entry.method}${entry.path}`,
    specUrl: path => `https://github.com/curtcox/device-based-auth/blob/main/${path}`,
    sourceUrl: path => `https://github.com/curtcox/device-based-auth/blob/main/${path}`,
    rewriteHref: href => (/^(spec|docs|packages)\//.test(href) ? `https://github.com/curtcox/device-based-auth/blob/main/${href}` : href),
    layout
  };
}

/** The site's page layout for kit-built pages: the same header and footer as the hand-written docs. */
export function layout({ title, description, body, path, kind, id }) {
  const meta = id ? `\n<meta name="dba-docs-id" content="${escapeHtml(id)}">` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} — devicebasedauth.org</title>
<meta name="description" content="${escapeHtml(description)}">${meta}
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/css/site.css">
<link rel="stylesheet" href="/docs-kit/kit.css">
<script type="module" src="/js/docs.js"></script>
</head>
<body>
<a class="skip-link" href="#main">Skip to content</a>
<header class="site-header"><div class="bar"><a class="brand" href="/"><img src="/logo.svg" alt="" width="43" height="28">devicebasedauth.org</a><nav class="site-nav" aria-label="Site"><a href="/docs/" aria-current="page">Docs</a><a href="/tools/">Tools</a><a href="/pricing.html">Pricing</a><a class="button small" href="/app.html">Dashboard</a></nav></div></header>
<main id="main" class="docs-kit docs-${escapeHtml(kind || 'page')}" data-path="${escapeHtml(path)}">
<p class="docs-crumbs"><a href="/docs/">Docs</a> › <a href="/docs/api/">API reference</a> · <a href="/docs/concepts/">Concepts</a> · <a href="/docs/examples/">Examples</a></p>
${body}
</main>
<footer class="site-footer"><div class="bar"><span>devicebasedauth.org</span><a href="/docs/">Docs</a><a href="/tools/">Developer tools</a><a href="/pricing.html">Pricing</a><a href="/app.html">Dashboard</a><a href="/openapi.json">OpenAPI</a><a href="/llms.txt">llms.txt</a><a href="/terms.html">Terms</a><a href="/privacy.html">Privacy</a><a href="/sitemap.html">Site map</a><a href="https://github.com/curtcox/device-based-auth">Source</a></div></footer>
</body>
</html>
`;
}
