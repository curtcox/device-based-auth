#!/usr/bin/env node
// Says whether this machine has what scripts/cloud-setup.sh installs, by using each: for CI, and to
// run first in a cloud session where something does not work.
import { execFileSync } from 'node:child_process';
import { chromium, webkit } from '@playwright/test';

const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const opens = async browser => { const open = await browser.launch(); try { const page = await open.newPage(); await page.setContent('<p>ok</p>'); if (await page.textContent('p') !== 'ok') throw new Error('shows no page'); return open.version(); } finally { await open.close(); } };

const CHECKS = {
  'Node 26': () => { if (!process.versions.node.startsWith('26.')) throw new Error(`this is ${process.version}, at ${process.execPath}`); return process.version; },
  'Task list': () => run('node_modules/.bin/tasklines', 'check', '--strict'),
  'Python packages': () => run('python3', '-c', 'import cryptography, requests; print(cryptography.__version__, requests.__version__)'),
  'Software TPM': () => run('swtpm', '--version').split('\n')[0],
  Chromium: () => opens(chromium),
  WebKit: () => opens(webkit),
};

for (const [name, check] of Object.entries(CHECKS)) {
  try { console.log(`ok      ${name}: ${await check()}`); } catch (error) { console.log(`MISSING ${name}: ${error.message.split('\n')[0]}`); process.exitCode = 1; }
}
