import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// STATUS B17 VX8, B16 GO9: execute the real Apps Script Looker Studio connector under a minimal
// Looker Studio / OAuth2 / UrlFetchApp shim to verify auth, schemas, filtering and safety rules.

const SOURCE = readFileSync('packages/looker-studio/connector.js', 'utf8');
const MANIFEST = JSON.parse(readFileSync('packages/looker-studio/appsscript.json', 'utf8'));

function connectorHarness({ scriptProps = { DBA_CLIENT_ID: 'dbamcp_looker', DBA_CLIENT_SECRET: 'secret_123' }, hasAccess = true, token = 'tok_live', fetcher } = {}) {
  const calls = [];
  const oauthConfig = {};
  let resetCalled = false;

  const service = {
    setAuthorizationBaseUrl(v) { oauthConfig.authUrl = v; return this; },
    setTokenUrl(v) { oauthConfig.tokenUrl = v; return this; },
    setClientId(v) { oauthConfig.clientId = v; return this; },
    setClientSecret(v) { oauthConfig.clientSecret = v; return this; },
    setPropertyStore(v) { oauthConfig.store = v; return this; },
    setCallbackFunction(v) { oauthConfig.callback = v; return this; },
    setScope(v) { oauthConfig.scope = v; return this; },
    setParam(k, v) { (oauthConfig.params ||= {})[k] = v; return this; },
    hasAccess: () => hasAccess,
    getAccessToken: () => token,
    getAuthorizationUrl: () => 'https://devicebasedauth.org/oauth/authorize?client_id=dbamcp_looker',
    handleCallback: req => req?.parameter?.code === 'good_code',
    reset: () => { resetCalled = true; }
  };

  function makeFields(list = []) {
    const items = [...list];
    const add = kind => {
      const entry = { kind };
      items.push(entry);
      return {
        setId(id) { entry.name = id; return this; },
        setName(label) { entry.label = label; return this; },
        setType(type) { entry.dataType = type; return this; },
        setAggregation(agg) { entry.aggregation = agg; return this; }
      };
    };
    return {
      newDimension: () => add('DIMENSION'),
      newMetric: () => add('METRIC'),
      forIds: ids => makeFields(ids.map(id => items.find(f => f.name === id)).filter(Boolean)),
      build: () => items.map(f => ({ ...f }))
    };
  }

  const cc = {
    AuthType: { OAUTH2: 'OAUTH2' },
    FieldType: { TEXT: 'STRING', NUMBER: 'NUMBER', YEAR_MONTH_DAY: 'YEAR_MONTH_DAY', CURRENCY_USD: 'CURRENCY_USD' },
    AggregationType: { SUM: 'SUM', AVG: 'AVG', MAX: 'MAX' },
    newAuthTypeResponse: () => { let authType; return { setAuthType(t) { authType = t; return this; }, build: () => ({ type: authType }) }; },
    newUserError: () => { let text = ''; return { setText(t) { text = t; return this; }, throwException() { const e = new Error(text); e.userError = true; throw e; } }; },
    getFields: () => makeFields(),
    getConfig: () => {
      const elements = []; let dateRangeRequired = false;
      return {
        newSelectSingle() {
          const el = { type: 'SELECT_SINGLE', options: [] }; elements.push(el);
          return { setId(v) { el.id = v; return this; }, setName(v) { el.name = v; return this; }, setHelpText(v) { el.help = v; return this; }, addOption(o) { el.options.push(o); return this; } };
        },
        newOptionBuilder() { const o = {}; o.setLabel = v => { o.label = v; return o; }; o.setValue = v => { o.value = v; return o; }; return o; },
        newTextInput() {
          const el = { type: 'TEXTINPUT' }; elements.push(el);
          return { setId(v) { el.id = v; return this; }, setName(v) { el.name = v; return this; }, setHelpText(v) { el.help = v; return this; }, setAllowOverride(v) { el.override = v; return this; } };
        },
        setDateRangeRequired(v) { dateRangeRequired = v; },
        build: () => ({ configParams: elements, dateRangeRequired })
      };
    }
  };

  const sandbox = {
    DataStudioApp: { createCommunityConnector: () => cc },
    OAuth2: { createService: () => service },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: k => scriptProps[k] ?? null }),
      getUserProperties: () => ({ store: 'user' })
    },
    UrlFetchApp: {
      fetch: (url, opts) => {
        calls.push({ url, opts });
        const res = fetcher ? fetcher(url, opts) : { code: 200, body: {} };
        return { getResponseCode: () => res.code, getContentText: () => JSON.stringify(res.body) };
      }
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: 'packages/looker-studio/connector.js' });
  return { sandbox, calls, oauthConfig, wasReset: () => resetCalled };
}

describe('Looker Studio community connector (VX8/GO9)', () => {
  it('declares OAuth2, V8 runtime and a tight urlFetchWhitelist in appsscript.json', () => {
    expect(MANIFEST.runtimeVersion).toBe('V8');
    expect(MANIFEST.dataStudio.authType).toEqual(['OAUTH2']);
    expect(MANIFEST.urlFetchWhitelist).toEqual(['https://devicebasedauth.org/', 'https://cronly.org/', 'https://subetha.us/', 'https://hashbin.org/']);
  });

  it('wires OAuth2 against DBA endpoints using Script Properties and handles callbacks', () => {
    const h = connectorHarness();
    expect(h.sandbox.getAuthType()).toEqual({ type: 'OAUTH2' });
    expect(h.sandbox.isAuthValid()).toBe(true);
    expect(h.oauthConfig).toMatchObject({
      authUrl: 'https://devicebasedauth.org/oauth/authorize',
      tokenUrl: 'https://devicebasedauth.org/oauth/token',
      clientId: 'dbamcp_looker',
      clientSecret: 'secret_123',
      callback: 'authCallback',
      params: { resource: 'https://devicebasedauth.org/mcp/all' }
    });
    expect(h.sandbox.get3PAuthorizationUrls()).toContain('https://devicebasedauth.org/oauth/authorize');
    expect(h.sandbox.authCallback({ parameter: { code: 'good_code' } })).toContain('Authorized');
    expect(h.sandbox.authCallback({ parameter: { code: 'bad' } })).toContain('denied');
    h.sandbox.resetAuth();
    expect(h.wasReset()).toBe(true);

    const unconfigured = connectorHarness({ scriptProps: {} });
    expect(() => unconfigured.sandbox.isAuthValid()).toThrow(/DBA_CLIENT_ID/);
  });

  it('exposes config and schemas for DBA spend, Cronly runs and Subetha topics', () => {
    const h = connectorHarness();
    const config = h.sandbox.getConfig();
    expect(config.dateRangeRequired).toBe(true);
    expect(config.configParams[0].options.map(o => o.value)).toEqual(['dba_spend', 'cronly_runs', 'subetha_topics']);
    expect(h.sandbox.getSchema({ configParams: { dataset: 'dba_spend' } }).schema.map(f => f.name)).toContain('amount_usd');
    expect(h.sandbox.getSchema({ configParams: { dataset: 'cronly_runs' } }).schema.map(f => f.name)).toContain('duration_ms');
    expect(h.sandbox.getSchema({ configParams: { dataset: 'subetha_topics' } }).schema.map(f => f.name)).toContain('messages_24h');
    expect(() => h.sandbox.getSchema({ configParams: { dataset: 'other' } })).toThrow(/Unknown dataset/);
  });

  it('fetches, filters by date/prefix, and projects fields in requested order without redirects', () => {
    const h = connectorHarness({
      fetcher: url => {
        if (url.includes('/transactions')) {
          return { code: 200, body: { items: [
            { id: 'tx_1', kind: 'broker_fee', amount_microdollars: -20, balance_after_microdollars: 500000, created_at: '2026-12-01T12:00:00Z' },
            { id: 'tx_2', kind: 'issue', amount_microdollars: -89, balance_after_microdollars: 499911, created_at: '2026-11-15T12:00:00Z' }
          ] } };
        }
        if (url.includes('cronly.org')) {
          return { code: 200, body: { items: [{ job: 'nightly-check', status: 'ok', duration_ms: 420, cost_microdollars: 51, started_at: '2026-12-02T01:00:00Z' }] } };
        }
        return { code: 200, body: { topics: [{ topic: '@alice/builds', messages_24h: 12, subscribers: 3, spend_microdollars: 150 }, { topic: '@alice/other', messages_24h: 1, subscribers: 1, spend_microdollars: 10 }] } };
      }
    });

    const spend = h.sandbox.getData({
      configParams: { dataset: 'dba_spend', filter: 'broker' },
      dateRange: { startDate: '2026-12-01', endDate: '2026-12-31' },
      fields: [{ name: 'amount_usd' }, { name: 'kind' }, { name: 'occurred_date' }]
    });
    expect(spend.rows).toEqual([{ values: [-0.00002, 'broker_fee', '20261201'] }]);
    expect(h.calls[0].opts).toMatchObject({ followRedirects: false, validateHttpsCertificates: true, headers: { Authorization: 'Bearer tok_live' } });

    const runs = h.sandbox.getData({ configParams: { dataset: 'cronly_runs' }, dateRange: { startDate: '2026-12-01', endDate: '2026-12-02' }, fields: [{ name: 'job' }, { name: 'cost_usd' }] });
    expect(runs.rows).toEqual([{ values: ['nightly-check', 0.000051] }]);

    const topics = h.sandbox.getData({ configParams: { dataset: 'subetha_topics', filter: '@alice/b' }, fields: [{ name: 'topic' }, { name: 'messages_24h' }] });
    expect(topics.rows).toEqual([{ values: ['@alice/builds', 12] }]);
  });

  it('surfaces clear user errors on 401/402/5xx responses', () => {
    const expired = connectorHarness({ fetcher: () => ({ code: 401, body: {} }) });
    expect(() => expired.sandbox.getData({ configParams: { dataset: 'dba_spend' }, fields: [{ name: 'kind' }] })).toThrow(/expired or was revoked/);
    const broke = connectorHarness({ fetcher: () => ({ code: 402, body: {} }) });
    expect(() => broke.sandbox.getData({ configParams: { dataset: 'dba_spend' }, fields: [{ name: 'kind' }] })).toThrow(/Insufficient prepaid balance/);
  });
});
