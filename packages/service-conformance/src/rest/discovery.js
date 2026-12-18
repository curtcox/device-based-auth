// Discovery and public metadata: spec/conventions.md (dba-site.json, dba-sites.json), the issuer's
// keys and OpenID metadata, the OpenAPI document and the labeled price list.
import { check, describe } from '../context.js';

const URL_FIELDS = ['openapi_url', 'llms_url', 'mcp_url', 'summary_url', 'link_url', 'deposit_url', 'link_status_url', 'signin_url', 'events_jwks_url'];
const METHODS = ['get', 'put', 'post', 'patch', 'delete'];

/** Every (method, path) of an OpenAPI document with its operation. */
export function operations(document) {
  return Object.entries(document.paths || {}).flatMap(([path, item]) => METHODS.filter(method => item[method]).map(method => ({ method, path, op: item[method] })));
}

function checkSite(site, where) {
  check(site && typeof site === 'object', `${where}: not an object`);
  for (const field of ['name', 'namespace', 'origin']) check(typeof site[field] === 'string' && site[field], `${where}: ${field} must be a non-empty string`);
  check(/^https?:\/\/[^/]+$/.test(site.origin), `${where}: origin must be an origin, got ${site.origin}`);
  for (const field of URL_FIELDS) check(site[field] === null || (typeof site[field] === 'string' && /^https?:\/\//.test(site[field])), `${where}: ${field} must be an absolute URL or null (absent interfaces are null), got ${JSON.stringify(site[field])}`);
  check(Array.isArray(site.service_tokens) && site.service_tokens.every(token => typeof token === 'string'), `${where}: service_tokens must be a list of strings`);
  // A site answering link checks gives both URLs (spec/conventions.md).
  if (site.service_tokens.includes('link-check')) check(site.link_status_url && site.signin_url, `${where}: link-check needs link_status_url and signin_url`);
}

export const cases = [
  {
    id: 'rest.discovery.site', spec: 'spec/conventions.md (dba-site.json)',
    title: 'dba-site.json describes the service, with null for absent interfaces',
    async run(ctx) {
      const response = await ctx.call('GET', '/.well-known/dba-site.json');
      check(response.status === 200, `GET /.well-known/dba-site.json: ${describe(response)}`);
      checkSite(response.body, 'dba-site.json');
      check(response.body.namespace === 'dba', `dba-site.json: namespace must be dba, got ${response.body.namespace}`);
      const github = response.body.github;
      check(github && typeof github === 'object', 'dba-site.json: DBA\'s entry adds github');
      for (const field of ['app_slug', 'install_url']) check(github[field] === null || typeof github[field] === 'string', `dba-site.json: github.${field} must be a string or null`);
      for (const field of ['oidc_audience', 'actions_repo']) check(typeof github[field] === 'string' && github[field], `dba-site.json: github.${field} must be a non-empty string`);
    }
  },
  {
    id: 'rest.discovery.sites', spec: 'spec/conventions.md (dba-sites.json)',
    title: 'dba-sites.json lists the sites, DBA\'s entry as dba-site.json gives it',
    async run(ctx) {
      const response = await ctx.call('GET', '/.well-known/dba-sites.json');
      check(response.status === 200, `GET /.well-known/dba-sites.json: ${describe(response)}`);
      check(response.body.dba_sites === 1 && Array.isArray(response.body.sites) && response.body.sites.length > 0, 'dba-sites.json: needs dba_sites: 1 and a non-empty sites list');
      response.body.sites.forEach((site, index) => checkSite(site, `dba-sites.json sites[${index}]`));
      // Every JSON response carries cost_microdollars; the site entry is the rest.
      const { cost_microdollars: _cost, ...own } = (await ctx.call('GET', '/.well-known/dba-site.json')).body;
      const listed = response.body.sites.find(site => site.namespace === 'dba');
      check(JSON.stringify(listed) === JSON.stringify(own), 'dba-sites.json: the dba entry differs from dba-site.json');
    }
  },
  {
    id: 'rest.discovery.keys', spec: 'spec/credential.md (issuer keys)',
    title: 'The issuer publishes public signing keys and OpenID metadata naming them',
    async run(ctx) {
      const keys = await ctx.call('GET', '/.well-known/jwks.json');
      check(keys.status === 200 && Array.isArray(keys.body?.keys) && keys.body.keys.length > 0, `GET /.well-known/jwks.json: ${describe(keys)}`);
      for (const key of keys.body.keys) {
        check(typeof key.kid === 'string' && key.kid, 'jwks.json: every key needs a kid');
        check(key.kty === 'EC' && key.crv === 'P-256', `jwks.json: key ${key.kid} must be an EC P-256 key (ES256)`);
        check(!('d' in key), `jwks.json: key ${key.kid} publishes private key material`);
      }
      const oidc = await ctx.call('GET', '/.well-known/openid-configuration');
      check(oidc.status === 200 && typeof oidc.body?.issuer === 'string', `GET /.well-known/openid-configuration: ${describe(oidc)}`);
      check(new URL(oidc.body.jwks_uri).pathname === '/.well-known/jwks.json', `openid-configuration: jwks_uri must name /.well-known/jwks.json, got ${oidc.body.jwks_uri}`);
    }
  },
  {
    id: 'rest.discovery.openapi', spec: 'frontend/openapi.json',
    title: 'The OpenAPI document offers every reference operation with the same access and price',
    async run(ctx) {
      const site = (await ctx.call('GET', '/.well-known/dba-site.json')).body;
      const path = new URL(site.openapi_url).pathname;
      const response = await ctx.call('GET', path);
      check(response.status === 200 && typeof response.body === 'object', `GET ${path}: ${describe(response)}`);
      check(/^3\./.test(response.body.openapi || ''), `${path}: not an OpenAPI 3 document`);
      const offered = new Map(operations(response.body).map(entry => [`${entry.method} ${entry.path}`, entry.op]));
      const problems = [];
      for (const { method, path: route, op } of operations(ctx.reference)) {
        const theirs = offered.get(`${method} ${route}`);
        if (!theirs) { problems.push(`missing ${method.toUpperCase()} ${route}`); continue; }
        if (JSON.stringify(theirs['x-access']) !== JSON.stringify(op['x-access'])) problems.push(`${method.toUpperCase()} ${route}: x-access ${JSON.stringify(theirs['x-access'])}, expected ${JSON.stringify(op['x-access'])}`);
        if ((theirs['x-billable'] ?? null) !== (op['x-billable'] ?? null)) problems.push(`${method.toUpperCase()} ${route}: x-billable ${theirs['x-billable']}, expected ${op['x-billable']}`);
      }
      check(!problems.length, `${problems.length} operation(s) differ from the reference:\n    ${problems.slice(0, 20).join('\n    ')}`);
    }
  },
  {
    id: 'rest.discovery.prices', spec: 'spec/conventions.md (money); PRINCIPLES.md §4.2.4',
    title: 'Prices are integer micro-dollars, and a quote of each listed operation matches the list',
    async run(ctx) {
      const list = await ctx.call('GET', '/api/v1/prices');
      check(list.status === 200 && list.body?.unit === 'microdollars' && list.body.skus && typeof list.body.skus === 'object', `GET /api/v1/prices: ${describe(list)}`);
      // A composite operation (an import is priced by the calls it makes) is quoted by its dry run
      // (rest.money.dry-run) and need not be listed; every listed one can be quoted alone.
      const skus = Object.entries(list.body.skus);
      check(skus.length > 0, '/api/v1/prices lists no operations');
      for (const [op, sku] of skus) {
        check(Number.isSafeInteger(sku.price_microdollars) && sku.price_microdollars >= 0, `/api/v1/prices: ${op} has no integer price_microdollars`);
        const quote = await ctx.call('GET', `/api/v1/quote?op=${encodeURIComponent(op)}`);
        check(quote.status === 200 && quote.body.quote_microdollars === sku.price_microdollars, `GET /api/v1/quote?op=${op}: expected ${sku.price_microdollars}, got ${describe(quote)}`);
      }
    }
  }
];
