// Browser tests for the static site in frontend/, against a real local Worker (wrangler dev,
// local mode, fresh state per run). Set PW_CHROMIUM_PATH to use a preinstalled Chromium when the
// installed @playwright/test version does not match the downloaded browser.
import { defineConfig, devices } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectorPort } from './scripts/local-worker.mjs';

// DBA_E2E_PORT lets two runs share a machine, but some tests need the local server's own origin
// (APP_ORIGIN in wrangler.local.toml), port 8787. When only the fake tally's port is taken (a
// sibling's test stack listens on 8790-8793), set DBA_E2E_TALLY_PORT and keep 8787.
const PORT = Number(process.env.DBA_E2E_PORT || 8787);
const TALLY_PORT = Number(process.env.DBA_E2E_TALLY_PORT || PORT + 5);
// Workers re-load this file; reuse the directory the main process made (inherited env).
process.env.DBA_E2E_STATE ||= mkdtempSync(join(tmpdir(), 'dba-e2e-'));

const chromium = process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {};

export default defineConfig({
  testDir: 'frontend/tests',
  timeout: 60000,
  expect: { timeout: 10000 },
  workers: 2,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'off'
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', launchOptions: chromium } },
    // An iPhone as near as a computer comes to one: how devices join an account and live side by side.
    { name: 'iphone', testMatch: /(join-account|move-account|pair-nearby|side-by-side)\.spec\.js/, use: devices['iPhone 15'] }
  ],
  // Money lives in tally: a fake one (scripts/fake-tally-server.mjs) stands in for it.
  webServer: [{
    command: `node scripts/fake-tally-server.mjs ${TALLY_PORT}`,
    url: `http://127.0.0.1:${TALLY_PORT}/health`,
    reuseExistingServer: false,
    timeout: 30000,
    stdout: 'ignore',
    stderr: 'pipe'
  }, {
    command: `npx wrangler dev --config wrangler.local.toml --local --port ${PORT} --inspector-port ${inspectorPort(PORT)} --persist-to ${process.env.DBA_E2E_STATE} --var TALLY_ORIGIN:http://127.0.0.1:${TALLY_PORT} --var TALLY_KEY:tly_dba_test`,
    url: `http://localhost:${PORT}/health`,
    reuseExistingServer: false,
    timeout: 120000,
    stdout: 'ignore',
    stderr: 'pipe'
  }]
});
