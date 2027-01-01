#!/usr/bin/env node
// Creates the operator GitHub App (D23) and gives its secrets to the production Worker, without showing them:
//
//   node scripts/create-github-app.mjs [--org NAME]
//
// It opens a page on this computer whose one button sends GitHub the settings below. GitHub asks the
// owner to confirm, makes the App and comes back here with a code, which this exchanges for the App's
// secrets. They go straight to `wrangler secret bulk` and are written nowhere else. Nothing uses them
// until the flag github_app is on, which it leaves to the owner.
// The App starts private, with the least the first pilot needs (docs/ops/vendor-registrations.md §1).
import { spawnSync } from 'node:child_process';
import { createPrivateKey, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SITE = 'https://devicebasedauth.org';
const ORGANISATION = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;

/**
 * The settings GitHub makes the App from. It tells every App about its own installations, so those
 * events are not listed. The code of an installation comes back to the callback page.
 */
export const appManifest = redirectUrl => ({
  name: 'devicebasedauth.org',
  url: SITE,
  description: 'Lets devices approved at devicebasedauth.org act on the repositories you choose.',
  public: false,
  redirect_url: redirectUrl,
  callback_urls: [`${SITE}/app.html`],
  request_oauth_on_install: true,
  setup_on_update: true,
  hook_attributes: { url: `${SITE}/api/v1/github/webhook`, active: true },
  default_permissions: { metadata: 'read', contents: 'read', checks: 'write' },
  default_events: []
});

/** The Worker's settings from GitHub's answer. GitHub writes the key as PKCS #1; the Worker reads PKCS #8. */
export function workerSecrets(app) {
  const secrets = {
    GITHUB_APP_ID: app.id && String(app.id), GITHUB_APP_SLUG: app.slug,
    GITHUB_APP_PRIVATE_KEY: app.pem && createPrivateKey(app.pem).export({ type: 'pkcs8', format: 'pem' }),
    GITHUB_CLIENT_ID: app.client_id, GITHUB_CLIENT_SECRET: app.client_secret, GITHUB_WEBHOOK_SECRET: app.webhook_secret
  };
  const missing = Object.keys(secrets).filter(name => !secrets[name]);
  if (missing.length) throw new Error(`GitHub's answer has no ${missing.join(', ')}`);
  return secrets;
}

const escaped = text => String(text).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const page = body => `<!doctype html><html lang="en"><meta charset="utf-8"><title>Create the GitHub App</title><main style="font:18px/1.5 system-ui;max-width:36rem;margin:3rem auto">${body}</main></html>`;

const startPage = (manifest, target) => page(`<h1>Create the GitHub App</h1>
<p>It may read code and write check runs, only on repositories you choose, and only you can install it.</p>
<form method="post" action="${escaped(target)}"><input type="hidden" name="manifest" value="${escaped(JSON.stringify(manifest))}"><button style="font:inherit">Go on to GitHub</button></form>`);

/** Exchange the code for the App; GitHub takes each code once, within an hour. */
async function convert(code, fetcher) {
  const response = await fetcher(`https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`, {
    method: 'POST', headers: { accept: 'application/vnd.github+json', 'user-agent': 'devicebasedauth.org' }, signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} to the code`);
  return response.json();
}

/**
 * Answers the two pages. `store(secrets)` keeps the secrets and throws when it cannot; a reload then
 * tries again with the same App, since its code is used up. `done(app)` is called once they are kept.
 */
export function handler({ organisation, state, origin, fetcher, store, done }) {
  const settings = organisation ? `https://github.com/organizations/${organisation}/settings/apps` : 'https://github.com/settings/apps';
  let app = null;
  const finish = async code => {
    app ??= await convert(code, fetcher);
    await store(workerSecrets(app));
    done(app);
    return page(`<h1>Done</h1><p>The App is made and the Worker has its secrets. Go back to the terminal.</p>`);
  };
  return async (request, response) => {
    const url = new URL(request.url, origin());
    const answer = (status, body) => response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }).end(body);
    if (request.method !== 'GET' || request.headers.host !== new URL(origin()).host) return answer(403, page('Refused.'));
    if (url.pathname === '/') return answer(200, startPage(appManifest(`${origin()}/made`), `${settings}/new?state=${state}`));
    if (url.pathname !== '/made') return answer(404, page('Nothing here.'));
    if (url.searchParams.get('state') !== state || !url.searchParams.get('code')) return answer(403, page('This did not come from the page that was opened here.'));
    try { return answer(200, await finish(url.searchParams.get('code'))); } catch (error) {
      const again = app ? `The App exists. Reload this page to try storing its secrets again; if that keeps failing, delete the App under <a href="${settings}">its settings</a> and start over.` : 'Start the command again.';
      return answer(502, page(`<h1>Not finished</h1><p>${escaped(error.message)}</p><p>${again}</p>`));
    }
  };
}

function putSecrets(secrets) {
  const { status } = spawnSync('npx', ['wrangler', 'secret', 'bulk'], { cwd: ROOT, input: JSON.stringify(secrets), stdio: ['pipe', 'inherit', 'inherit'] });
  if (status !== 0) throw new Error('wrangler did not store the secrets (see the terminal)');
}

function main([option, organisation]) {
  if (option && (option !== '--org' || !ORGANISATION.test(organisation ?? ''))) throw new Error('Usage: node scripts/create-github-app.mjs [--org NAME]');
  let origin;
  const done = app => {
    console.log(`Made ${app.html_url}. The Worker has its six settings.\nNext: turn on github_app in the variable DBA_PROVIDER_FLAGS, keeping what it has, and deploy (docs/ops/vendor-registrations.md §1).`);
    server.close();
    server.closeIdleConnections();
  };
  const server = createServer(handler({ organisation, state: randomBytes(24).toString('base64url'), origin: () => origin, fetcher: fetch, store: putSecrets, done }));
  server.listen(0, '127.0.0.1', () => {
    origin = `http://127.0.0.1:${server.address().port}`;
    console.log(`Open ${origin}/ in the browser where you are signed in to GitHub. Ctrl-C stops this.`);
    if (process.platform === 'darwin') spawnSync('open', [origin]);
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 2; }
}
