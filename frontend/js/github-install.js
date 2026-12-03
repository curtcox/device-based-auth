/**
 * The GitHub App install round trip as the dashboard's GitHub page reads it (STATUS B12 GH1): no
 * DOM here, so the tests can check it directly; dashboard-github.js uses it.
 */

/** The GitHub install address with our state added. */
export function installUrl(authorizeUrl, state) {
  const url = new URL(authorizeUrl);
  url.searchParams.set('state', state);
  return url.toString();
}

/**
 * The parts of an install return in `search`, or null when it is not one: GitHub's
 * `installation_id` (digits), `setup_action`, and either `code` or an `error`.
 */
export function installReturn(search) {
  const params = new URLSearchParams(search);
  const id = params.get('installation_id');
  if (!id && params.get('setup_action') !== 'request') return null;
  if (id && !/^\d{1,20}$/.test(id)) return null;
  return { installationId: id, setupAction: params.get('setup_action'), code: params.get('code'), state: params.get('state'), error: params.get('error_description') || params.get('error') };
}
