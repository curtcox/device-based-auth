import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { appManifest, handler, workerSecrets } from './create-github-app.mjs';
import { signAppJwt } from '../src/providers/platform/github.js';

const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
const app = { id: 42, slug: 'devicebasedauth-org', pem, client_id: 'Iv1.x', client_secret: 'cs-hidden', webhook_secret: 'wh-hidden', html_url: 'https://github.com/apps/devicebasedauth-org' };

let server;
afterEach(() => server?.close());

/** The real handler on a real port, with GitHub and the secret store replaced. */
async function start({ store = vi.fn(), status = 201, organisation } = {}) {
  let origin;
  const fetcher = vi.fn(async () => new Response(JSON.stringify(app), { status }));
  const done = vi.fn();
  server = createServer(handler({ organisation, state: 'st', origin: () => origin, fetcher, store, done }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, fetcher, store, done, get: path => fetch(origin + path) };
}

describe('the App that is asked for', () => {
  it('starts private, with no more than the pilot needs', () => {
    const manifest = appManifest('http://127.0.0.1:1/made');
    expect(manifest.public).toBe(false);
    expect(manifest.default_permissions).toEqual({ metadata: 'read', contents: 'read', checks: 'write' });
    expect(manifest.callback_urls).toEqual(['https://devicebasedauth.org/app.html']);
  });

  it('is sent to the owner\'s account, or to the organisation named', async () => {
    const own = await start();
    expect(await (await own.get('/')).text()).toContain('action="https://github.com/settings/apps/new?state=st"');
    server.close();
    const named = await start({ organisation: 'example' });
    expect(await (await named.get('/')).text()).toContain('action="https://github.com/organizations/example/settings/apps/new?state=st"');
  });
});

describe('its secrets', () => {
  it('reach the store as the Worker reads them, and never the page', async () => {
    const { get, fetcher, store, done } = await start();
    const text = await (await get('/made?code=c0de&state=st')).text();
    expect(fetcher.mock.calls[0][0]).toBe('https://api.github.com/app-manifests/c0de/conversions');
    const [secrets] = store.mock.calls[0];
    expect(createPrivateKey(secrets.GITHUB_APP_PRIVATE_KEY).asymmetricKeyType).toBe('rsa');
    expect((await signAppJwt(secrets)).split('.')).toHaveLength(3);
    for (const secret of ['cs-hidden', 'wh-hidden', 'PRIVATE KEY']) expect(text).not.toContain(secret);
    expect(done).toHaveBeenCalledOnce();
  });

  it('are refused when one is missing', () => {
    expect(() => workerSecrets({ ...app, webhook_secret: null })).toThrow('no GITHUB_WEBHOOK_SECRET');
  });

  it('can be stored on a second try, with the code used once', async () => {
    const store = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue();
    const { get, fetcher, done } = await start({ store });
    const first = await get('/made?code=c&state=st');
    expect([first.status, await first.text()]).toEqual([502, expect.stringContaining('The App exists')]);
    expect(done).not.toHaveBeenCalled();
    expect((await get('/made?code=c&state=st')).status).toBe(200);
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

it('takes no code that it did not ask for', async () => {
  const { get, fetcher, store } = await start();
  for (const path of ['/made?code=c&state=other', '/made?code=c', '/made?state=st']) expect((await get(path)).status).toBe(403);
  expect(fetcher).not.toHaveBeenCalled();
  expect(store).not.toHaveBeenCalled();
});

it('says when GitHub refuses the code, and stores nothing', async () => {
  const { get, store } = await start({ status: 404 });
  const response = await get('/made?code=old&state=st');
  expect([response.status, await response.text()]).toEqual([502, expect.stringContaining('GitHub answered 404')]);
  expect(store).not.toHaveBeenCalled();
});
