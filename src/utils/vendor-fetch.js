/**
 * The fetch used for vendor calls (workload issuers' keys, provider links' token services).
 * Tests inject PROVIDER_FETCH. A local server (`ENVIRONMENT = "local"`) may also set
 * LOCAL_VENDOR_ORIGIN, which sends every vendor call to `<origin>/<host><path>` instead, so the
 * docs samples run against fake GitHub, Google and Microsoft endpoints (STATUS B17, VX14). Any
 * other environment ignores it: production always calls the vendors themselves.
 */
export function vendorFetch(env) {
  if (env.PROVIDER_FETCH) return env.PROVIDER_FETCH;
  const origin = env.ENVIRONMENT === 'local' ? env.LOCAL_VENDOR_ORIGIN : undefined;
  if (!origin) return fetch;
  return (url, init) => { const u = new URL(String(url)); return fetch(`${origin.replace(/\/$/, '')}/${u.host}${u.pathname}${u.search}`, init); };
}
