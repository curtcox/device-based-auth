/**
 * The fetch used for vendor calls (workload issuers' keys, provider links' token services).
 * Tests inject PROVIDER_FETCH. A local server (`ENVIRONMENT = "local"`) may also set
 * LOCAL_VENDOR_ORIGIN, which sends every vendor call to `<origin>/<host><path>` instead, so the
 * docs samples run against fake GitHub, Google and Microsoft endpoints (STATUS B17, VX14). Any
 * other environment ignores it: production always calls the vendors themselves.
 */
export function vendorFetch(env) {
  return env.PROVIDER_FETCH || localVendorFetch(env) || fetch;
}

/**
 * The LOCAL_VENDOR_ORIGIN mapping alone (local mode only), or null. Client ID Metadata Documents
 * use it too, so the four-site local stack's fake Claude and ChatGPT clients host their documents
 * on the fake vendor server (docs/samples/joined-vendors.mjs).
 */
export function localVendorFetch(env) {
  const origin = env.ENVIRONMENT === 'local' ? env.LOCAL_VENDOR_ORIGIN : undefined;
  if (!origin) return null;
  return (url, init) => { const u = new URL(String(url)); return fetch(`${origin.replace(/\/$/, '')}/${u.host}${u.pathname}${u.search}`, init); };
}
