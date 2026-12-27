// @vitest-environment jsdom
// A guide says which features are not turned on yet, by the names the server gives them, until they are.
import { afterEach, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { closePage, openPage } from '../../test-utils/page.js';
import { FLAGS } from '../../src/providers/registry.js';

afterEach(closePage);

const hidden = async answer => {
  openPage({ at: '/docs/github.html', answers: { 'GET /api/v1/providers': answer } });
  await (await import('./not-yet.js')).hideNotesOfWhatIsOn();
  return Object.fromEntries([...document.querySelectorAll('[data-until]')].map(note => [note.dataset.until, note.hidden]));
};

it('hides a note once its feature is on, and keeps it when the server cannot say', async () => {
  expect(await hidden({ flags: [{ id: 'github_app', enabled: true }, { id: 'github_secret_scanning', enabled: false }] })).toEqual({ github_app: true, github_secret_scanning: false });
  expect(await hidden(Response.json({ error: 'Busy' }, { status: 503 }))).toEqual({ github_app: false, github_secret_scanning: false });
});

it('names flags that exist', () => {
  const named = readdirSync('frontend/docs').filter(file => file.endsWith('.html')).flatMap(file => [...readFileSync(`frontend/docs/${file}`, 'utf8').matchAll(/data-until="([^"]*)"/g)].map(([, flag]) => flag));
  expect(named).not.toEqual([]);
  expect(FLAGS.map(flag => flag.id)).toEqual(expect.arrayContaining(named));
});
