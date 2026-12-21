/* global DataStudioApp, OAuth2, PropertiesService, UrlFetchApp */

/**
 * Looker Studio / Data Studio Community Connector for devicebasedauth.org, cronly.org and
 * subetha.us (task B17 VX8, B16 GO9; todo/google_integration.md §12.2).
 *
 * Authenticates via OAuth2 using a confidential client registered on the DBA dashboard
 * (preset: `looker-studio`, redirect `https://script.google.com/macros/d/<scriptId>/usercallback`).
 * Store `DBA_CLIENT_ID` and `DBA_CLIENT_SECRET` in Script Properties; never hardcode them.
 */

const DBA_ORIGIN = 'https://devicebasedauth.org';
const DATASETS = {
  dba_spend: {
    label: 'DBA spend and transactions',
    url: `${DBA_ORIGIN}/api/v1/transactions?limit=200`,
    fields: [
      { id: 'occurred_date', name: 'Date', type: 'YEAR_MONTH_DAY', kind: 'DIMENSION' },
      { id: 'kind', name: 'Operation', type: 'TEXT', kind: 'DIMENSION' },
      { id: 'reference_id', name: 'Reference ID', type: 'TEXT', kind: 'DIMENSION' },
      { id: 'amount_microdollars', name: 'Amount (µ$)', type: 'NUMBER', kind: 'METRIC', agg: 'SUM' },
      { id: 'amount_usd', name: 'Amount (USD)', type: 'CURRENCY_USD', kind: 'METRIC', agg: 'SUM' },
      { id: 'balance_after_usd', name: 'Balance after (USD)', type: 'CURRENCY_USD', kind: 'METRIC', agg: 'AVG' }
    ]
  },
  cronly_runs: {
    label: 'Cronly recent runs',
    url: 'https://cronly.org/api/v1/runs?limit=200',
    fields: [
      { id: 'started_date', name: 'Run date', type: 'YEAR_MONTH_DAY', kind: 'DIMENSION' },
      { id: 'job', name: 'Job', type: 'TEXT', kind: 'DIMENSION' },
      { id: 'status', name: 'Status', type: 'TEXT', kind: 'DIMENSION' },
      { id: 'duration_ms', name: 'Duration (ms)', type: 'NUMBER', kind: 'METRIC', agg: 'AVG' },
      { id: 'cost_microdollars', name: 'Cost (µ$)', type: 'NUMBER', kind: 'METRIC', agg: 'SUM' },
      { id: 'cost_usd', name: 'Cost (USD)', type: 'CURRENCY_USD', kind: 'METRIC', agg: 'SUM' }
    ]
  },
  subetha_topics: {
    label: 'Subetha topic statistics',
    url: 'https://subetha.us/v1/topics',
    fields: [
      { id: 'topic', name: 'Topic', type: 'TEXT', kind: 'DIMENSION' },
      { id: 'messages_24h', name: 'Messages (24h)', type: 'NUMBER', kind: 'METRIC', agg: 'SUM' },
      { id: 'subscribers', name: 'Subscribers', type: 'NUMBER', kind: 'METRIC', agg: 'MAX' },
      { id: 'spend_microdollars', name: 'Spend (µ$)', type: 'NUMBER', kind: 'METRIC', agg: 'SUM' },
      { id: 'spend_usd', name: 'Spend (USD)', type: 'CURRENCY_USD', kind: 'METRIC', agg: 'SUM' }
    ]
  }
};

function cc_() { return DataStudioApp.createCommunityConnector(); }
function userError_(message) { cc_().newUserError().setText(message).throwException(); }

// eslint-disable-next-line no-unused-vars -- Looker Studio entry point.
function isAdminUser() { return false; }

// eslint-disable-next-line no-unused-vars -- Looker Studio entry point.
function getAuthType() {
  const AuthTypes = cc_().AuthType;
  return cc_().newAuthTypeResponse().setAuthType(AuthTypes.OAUTH2).build();
}

function getOAuthService() {
  const props = PropertiesService.getScriptProperties();
  const clientId = props.getProperty('DBA_CLIENT_ID');
  const clientSecret = props.getProperty('DBA_CLIENT_SECRET');
  if (!clientId || !clientSecret) {
    userError_('Configure DBA_CLIENT_ID and DBA_CLIENT_SECRET in Script Properties using the looker-studio Registered Client preset.');
  }
  return OAuth2.createService('dba')
    .setAuthorizationBaseUrl(`${DBA_ORIGIN}/oauth/authorize`)
    .setTokenUrl(`${DBA_ORIGIN}/oauth/token`)
    .setClientId(clientId)
    .setClientSecret(clientSecret)
    .setPropertyStore(PropertiesService.getUserProperties())
    .setCallbackFunction('authCallback')
    .setScope('transactions:read cronly:read subetha:subscribe joined:read offline_access')
    .setParam('resource', `${DBA_ORIGIN}/mcp/all`);
}

// eslint-disable-next-line no-unused-vars -- Looker Studio entry point.
function isAuthValid() { return getOAuthService().hasAccess(); }

// eslint-disable-next-line no-unused-vars -- Looker Studio entry point.
function resetAuth() { getOAuthService().reset(); }

// eslint-disable-next-line no-unused-vars -- Looker Studio entry point.
function get3PAuthorizationUrls() { return getOAuthService().getAuthorizationUrl(); }

// eslint-disable-next-line no-unused-vars -- Looker Studio OAuth2 callback.
function authCallback(request) {
  const authorized = getOAuthService().handleCallback(request);
  return authorized ? 'Authorized with devicebasedauth.org. You may close this tab.' : 'Authorization was denied.';
}

// eslint-disable-next-line no-unused-vars -- Looker Studio entry point.
function getConfig() {
  const config = cc_().getConfig();
  const select = config.newSelectSingle().setId('dataset').setName('Dataset').setHelpText('Choose which site dataset to report on.');
  for (const [id, spec] of Object.entries(DATASETS)) select.addOption(config.newOptionBuilder().setLabel(spec.label).setValue(id));
  config.newTextInput().setId('filter').setName('Optional filter').setHelpText('Optional job name (Cronly), topic prefix (Subetha) or operation kind (DBA).').setAllowOverride(true);
  config.setDateRangeRequired(true);
  return config.build();
}

function fieldsFor_(datasetId) {
  const spec = DATASETS[datasetId];
  if (!spec) userError_(`Unknown dataset "${datasetId}". Choose one of: ${Object.keys(DATASETS).join(', ')}.`);
  const fields = cc_().getFields();
  const types = cc_().FieldType;
  const aggs = cc_().AggregationType;
  for (const f of spec.fields) {
    const built = (f.kind === 'METRIC' ? fields.newMetric() : fields.newDimension()).setId(f.id).setName(f.name).setType(types[f.type]);
    if (f.agg) built.setAggregation(aggs[f.agg]);
  }
  return fields;
}

// eslint-disable-next-line no-unused-vars -- Looker Studio entry point.
function getSchema(request) {
  const datasetId = request?.configParams?.dataset || 'dba_spend';
  return { schema: fieldsFor_(datasetId).build() };
}

function ymd_(value) {
  const date = typeof value === 'number' ? new Date(value > 1e12 ? value : value * 1000) : new Date(value || 0);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10).replaceAll('-', '');
}

function inRange_(ymd, range) {
  if (!range || !ymd) return true;
  const start = range.startDate ? String(range.startDate).replaceAll('-', '') : '';
  const end = range.endDate ? String(range.endDate).replaceAll('-', '') : '';
  if (start && ymd < start) return false;
  if (end && ymd > end) return false;
  return true;
}

function fetchJson_(url) {
  if (!/^https:\/\/(devicebasedauth\.org|cronly\.org|subetha\.us|hashbin\.org)\//.test(url)) {
    userError_('Refused request to non-whitelisted host.');
  }
  const service = getOAuthService();
  if (!service.hasAccess()) userError_('Sign in to devicebasedauth.org first.');
  const response = UrlFetchApp.fetch(url, {
    method: 'get',
    headers: { Authorization: `Bearer ${service.getAccessToken()}`, Accept: 'application/json' },
    followRedirects: false,
    validateHttpsCertificates: true,
    muteHttpExceptions: true
  });
  const code = response.getResponseCode();
  if (code === 401) userError_('Your devicebasedauth.org authorization expired or was revoked. Reconnect this data source.');
  if (code === 402) userError_('Insufficient prepaid balance for this read. Top up your balance on the site.');
  if (code < 200 || code >= 300) userError_(`Site answered HTTP ${code}.`);
  return JSON.parse(response.getContentText() || '{}');
}

/** One row per dataset item, or null to leave the item out (outside the date range, or not matching the filter). */
const ROW_BUILDERS_ = {
  dba_spend(item, filter, dateRange) {
    const date = ymd_(item.created_at ?? item.at);
    const kind = String(item.kind ?? '');
    if (!inRange_(date, dateRange) || (filter && !kind.includes(filter))) return null;
    const micro = Number(item.amount_microdollars ?? item.amount ?? 0);
    const bal = Number(item.balance_after_microdollars ?? item.balance_after ?? 0);
    return { occurred_date: date, kind, reference_id: String(item.id ?? ''), amount_microdollars: micro, amount_usd: micro / 1e6, balance_after_usd: bal / 1e6 };
  },
  cronly_runs(item, filter, dateRange) {
    const date = ymd_(item.started_at ?? item.created_at);
    const job = String(item.job ?? item.job_name ?? '');
    if (!inRange_(date, dateRange) || (filter && !job.includes(filter))) return null;
    const micro = Number(item.cost_microdollars ?? 0);
    return { started_date: date, job, status: String(item.status ?? ''), duration_ms: Number(item.duration_ms ?? 0), cost_microdollars: micro, cost_usd: micro / 1e6 };
  },
  subetha_topics(item, filter) {
    const topic = String(item.topic ?? item.name ?? '');
    if (filter && !topic.startsWith(filter)) return null;
    const micro = Number(item.spend_microdollars ?? 0);
    return { topic, messages_24h: Number(item.messages_24h ?? 0), subscribers: Number(item.subscribers ?? 0), spend_microdollars: micro, spend_usd: micro / 1e6 };
  }
};

function normalizeRows_(datasetId, data, filter, dateRange) {
  if (!Object.prototype.hasOwnProperty.call(ROW_BUILDERS_, datasetId)) return [];
  const items = Array.isArray(data.items) ? data.items : Array.isArray(data.topics) ? data.topics : [];
  return items.map(item => ROW_BUILDERS_[datasetId](item, filter, dateRange)).filter(row => row !== null);
}

// eslint-disable-next-line no-unused-vars -- Looker Studio entry point.
function getData(request) {
  const datasetId = request?.configParams?.dataset || 'dba_spend';
  const spec = DATASETS[datasetId];
  if (!spec) userError_(`Unknown dataset "${datasetId}".`);
  const requestedIds = (request?.fields || []).map(f => f.name);
  const fields = fieldsFor_(datasetId).forIds(requestedIds);
  const data = fetchJson_(spec.url);
  const filter = String(request?.configParams?.filter || '').trim();
  const normalized = normalizeRows_(datasetId, data, filter, request?.dateRange);
  const schema = fields.build();
  const rows = normalized.map(record => ({ values: schema.map(f => record[f.name] ?? null) }));
  return { schema, rows };
}
