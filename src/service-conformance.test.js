// The service conformance suite (packages/service-conformance, spec/service-conformance.md) run
// against this implementation in-process: the Worker on in-memory storage, the fake tally, and the
// static site served from frontend/ with the headers frontend/_headers gives every page.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { testEnv, worker, runAlarms } from '../test-utils/env.js';
import { runConformance, localDevAdapter, CASES } from '../packages/service-conformance/src/index.js';

const ROOT = new URL('../', import.meta.url).pathname;
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', json: 'application/json', txt: 'text/plain' };

/** The `/*` rule of frontend/_headers: what Cloudflare's asset server adds to every page. */
function defaultHeaders() {
  const lines = readFileSync(join(ROOT, 'frontend/_headers'), 'utf8').split('\n');
  const start = lines.indexOf('/*');
  const headers = {};
  for (const line of lines.slice(start + 1)) {
    if (!/^\s+\S/.test(line)) break;
    const [name, ...value] = line.trim().split(':');
    headers[name] = value.join(':').trim();
  }
  return headers;
}

/** A static asset server for frontend/, as the ASSETS binding is in production. */
function assets() {
  const headers = defaultHeaders();
  return {
    async fetch(request) {
      let path = decodeURIComponent(new URL(request.url).pathname);
      if (path.endsWith('/')) path += 'index.html';
      const file = join(ROOT, 'frontend', path);
      if (!file.startsWith(join(ROOT, 'frontend')) || !existsSync(file) || !statSync(file).isFile()) return new Response('Not found', { status: 404, headers });
      return new Response(readFileSync(file), { headers: { ...headers, 'Content-Type': TYPES[path.split('.').pop()] || 'application/octet-stream' } });
    }
  };
}

// Date.now runs ahead by what the suite has paused for (see pause below).
const clock = { offset: 0 };
const realNow = Date.now;
beforeAll(() => { Date.now = () => realNow() + clock.offset; });
afterAll(() => { Date.now = realNow; });

/** Run `ids` against this implementation with `alter` changing each response (or answering instead). */
async function runAgainst(ids, alter) {
  const env = await testEnv();
  env.ASSETS = assets();
  return runConformance({
    origin: 'http://localhost:8787',
    fetch: async request => (await alter(request.clone(), () => worker.fetch(request, env))) ?? worker.fetch(request, env),
    adapter: localDevAdapter(),
    // Waiting moves a virtual clock and runs what fell due (a status list's publish, a circle's
    // minimum wait), so the in-process run takes no real time to wait.
    pause: async ms => { clock.offset += ms; await runAlarms(env); },
    reference: JSON.parse(readFileSync(join(ROOT, 'frontend/openapi.json'), 'utf8')),
    frameReleases: JSON.parse(readFileSync(join(ROOT, 'frontend/frame/integrity.json'), 'utf8')),
    select: id => ids.includes(id)
  });
}

/** A JSON response with `body` changed by `edit`. */
const editJson = async (response, edit) => {
  const body = edit(await response.json());
  const headers = new Headers(response.headers); headers.delete('Content-Length');
  return new Response(JSON.stringify(body), { status: response.status, headers });
};

describe('service conformance suite, against this implementation', () => {
  let results;
  beforeAll(async () => {
    results = await runAgainst(CASES.map(entry => entry.id), async () => null);
  }, 120_000);

  for (const entry of CASES) {
    it(`${entry.id}: ${entry.title}`, () => {
      const result = results.find(r => r.id === entry.id);
      expect(result.message ?? '').toBe('');
      expect(result.ok).toBe(true);
      // Only the browser cases may skip here: the local-dev adapter has every hook.
      if (entry.needs !== 'browser') expect(result.skipped).toBeUndefined();
    });
  }
});

// The suite must fail a service that breaks the specs: each fault below is one it should catch.
describe('service conformance suite, against a faulty service', () => {
  const fails = async (id, alter) => {
    const [result] = await runAgainst([id], alter);
    expect(result.ok, `${id} passed a faulty service`).toBe(false);
    return result.message;
  };

  it('catches a session route open to anyone', async () => {
    expect(await fails('rest.access.anonymous', async request => new URL(request.url).pathname === '/api/v1/keys' && !request.headers.get('Authorization') ? Response.json({ items: [] }) : null)).toContain('GET /api/v1/keys');
  });

  it('catches a list without next_cursor', async () => {
    expect(await fails('rest.lists.cursor', async (request, pass) => new URL(request.url).pathname === '/api/v1/devices' ? editJson(await pass(), ({ next_cursor: _gone, ...rest }) => rest) : null)).toContain('next_cursor');
  });

  it('catches a 402 without required_microdollars', async () => {
    expect(await fails('rest.money.insufficient', async (request, pass) => {
      const response = await pass();
      return response.status === 402 ? editJson(response, ({ required_microdollars: _gone, ...rest }) => rest) : response;
    })).toContain('required_microdollars');
  });

  it('catches a status list that never shows a revocation', async () => {
    const first = new Map();
    expect(await fails('rest.devices.revoke', async (request, pass) => {
      const path = new URL(request.url).pathname;
      if (!path.startsWith('/status/v1/lists/')) return null;
      if (!first.has(path)) first.set(path, await (await pass()).text());
      return new Response(first.get(path), { headers: { 'Content-Type': 'application/statuslist+jwt' } });
    })).toContain('still verifies');
  });

  it('catches a frame document that refuses to be framed', async () => {
    expect(await fails('frame.headers.document', async (request, pass) => {
      if (!new URL(request.url).pathname.startsWith('/frame/v1/')) return null;
      const response = await pass();
      const headers = new Headers(response.headers); headers.set('X-Frame-Options', 'DENY');
      return new Response(response.body, { status: response.status, headers });
    })).toContain('X-Frame-Options');
  });

  it('catches a released frame file that changed', async () => {
    expect(await fails('frame.releases.immutable', async request => new URL(request.url).pathname === '/frame/v1/frame.js' ? new Response('changed', { headers: { 'Content-Type': 'text/javascript' } }) : null)).toContain('/frame/v1/frame.js');
  });

  it('catches a gate callback that takes an answer signed by another key', async () => {
    expect(await fails('gates.webhook.callback', async (request, pass) => {
      if (!/\/api\/v1\/gate-links\/.+\/callback$/.test(new URL(request.url).pathname)) return null;
      const response = await pass();
      return response.status === 403 ? Response.json({ status: 'pending' }) : response;
    })).toContain('another key');
  });

  it('catches a service-circle status that may be cached', async () => {
    expect(await fails('circles.service.status', async (request, pass) => {
      if (new URL(request.url).pathname !== '/api/v1/service-circles/status') return null;
      const response = await pass();
      const headers = new Headers(response.headers); headers.set('Cache-Control', 'public, max-age=60');
      return new Response(response.body, { status: response.status, headers });
    })).toContain('no-store');
  });

  it('catches an Idempotency-Key replay that charges again', async () => {
    let seen = 0;
    expect(await fails('rest.money.idempotency', async (request, pass) => {
      if (new URL(request.url).pathname !== '/api/v1/credentials' || request.method !== 'POST' || !request.headers.get('Idempotency-Key')) return null;
      const response = await pass();
      return ++seen === 2 ? editJson(response, body => ({ ...body, cost_microdollars: 111 })) : response;
    })).toContain('cost nothing');
  });

  it('catches an export whose later pages lose records', async () => {
    expect(await fails('export.pages', async (request, pass) => {
      const url = new URL(request.url);
      if (url.pathname !== '/api/v1/export' || !url.searchParams.has('cursor')) return null;
      return editJson(await pass(), ({ credentials: _gone, ...rest }) => rest);
    })).toContain('credentials has');
  });
});

it('spec/service-conformance.md lists every case, and no case that does not exist', () => {
  const rows = readFileSync(join(ROOT, 'spec/service-conformance.md'), 'utf8').match(/^\| `[a-z.*-]+` \|/gm).map(row => row.slice(3, -3));
  const covered = id => rows.some(row => row === id || (row.endsWith('.*') && id.startsWith(row.slice(0, -1))));
  expect(CASES.map(entry => entry.id).filter(id => !covered(id))).toEqual([]);
  expect(rows.filter(row => !CASES.some(entry => entry.id === row || (row.endsWith('.*') && entry.id.startsWith(row.slice(0, -1)))))).toEqual([]);
});
