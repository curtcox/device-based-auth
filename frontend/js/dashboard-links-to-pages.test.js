// @vitest-environment jsdom
// Every dashboard address the server, docs and packages hand out opens the page it names. An address
// the dashboard does not know shows Credentials instead, so a wrong one looks like it worked.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterEach, expect, it } from 'vitest';
import { appears, closePage, shown } from '../../test-utils/page.js';
import { testEnv } from '../../test-utils/env.js';
import { openDashboard } from '../../test-utils/local-page.js';

afterEach(closePage);

/** page → a file that links to it (`/app.html#page`, or `path: '#page'` of a notice); and the files that link to /dashboard, which is no page. */
function linkedPages() {
  const files = execFileSync('git', ['ls-files', 'src', 'packages', 'frontend', 'scripts', 'docs', 'integrations'], { encoding: 'utf8' }).split('\n')
    .filter(f => /\.(js|mjs|html|md|json)$/.test(f) && !/\.test\.|\/tests\/|\/dist\/|\/v\d+(\.\d+)*\//.test(f));
  const pages = new Map(); const gone = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const [, page] of text.matchAll(/(?:\/app\.html|path: ['"`])#([a-z][a-z-]*)/g)) pages.set(page, file);
    if (/(?:\.org|rigin\}|ORIGIN\})\/dashboard/.test(text)) gone.push(file);
  }
  return { pages, gone };
}

it('opens the page each link names', async () => {
  const env = await testEnv();
  const { pages, gone } = linkedPages();
  expect(gone).toEqual([]);
  expect([...pages.keys()]).toEqual(expect.arrayContaining(['workload', 'identities', 'billing', 'clients', 'approvals']));
  const { address } = await openDashboard(env, 'ann', '#panic');
  await appears('#view h1');
  const { render } = await import('./dashboard.js');
  const lost = [];
  for (const [page, file] of pages) {
    if (page === 'credentials' || page === 'main') continue;
    address.hash = `#${page}`;
    await render();
    if (shown('#view h1')?.textContent === 'Credentials') lost.push(`${file}: #${page}`);
  }
  expect(lost).toEqual([]);
});
