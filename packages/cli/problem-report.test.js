import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { fakeReportsRelay } from '../../test-utils/reports-relay.js';
import { createRecorder } from './problem-recorder.js';
import { reportProblem, terminal } from './problem-report.js';
import { Reporter } from './vendor/subetha-reports/reports.js';

const ORIGIN = 'https://dba.example';
/** A person who gives these answers, a server configured with `settings`, and what SubEtha is sent. */
async function session(answers, { settings, offline = false } = {}) {
  const relay = await fakeReportsRelay();
  const asked = [];
  const said = [];
  const io = { say: line => said.push(line), ask: async question => { asked.push(question); return answers.shift() ?? ''; } };
  const fetch = async (url, init) => {
    if (offline) throw new TypeError('fetch failed');
    if (new URL(url).origin === ORIGIN) return Response.json({ problem_reports: settings === undefined ? relay.settings : settings });
    return Response.json(await relay.accept(init.body), { status: 201 });
  };
  const recorder = createRecorder({ Reporter, app: 'dba', version: '1.2.3', fetch, storage: { getItem: () => null, setItem() {} } });
  return { asked, said, reports: relay.reports, report: options => reportProblem({ recorder, origin: ORIGIN, io, fetch, ...options }), recorder };
}

describe('reportProblem', () => {
  it('sends exactly what it printed, once the person agrees', async () => {
    const t = await session(['It hangs. My code is 7KQ2-M4XW-ZP9D', 'y']);
    t.recorder.step('command', { command: 'recover' });
    expect(await t.report()).toMatch(/^R-/);
    expect(t.reports).toHaveLength(1);
    expect(t.reports[0].text).toBe(t.said[0]);
    expect(JSON.parse(t.said[0])).toMatchObject({ app: 'dba', version: '1.2.3', note: expect.stringContaining('It hangs.') });
    expect(t.said[0]).not.toContain('7KQ2');
    expect(t.said.join('\n')).toContain('deleted after 14 days');
    expect(t.said.join('\n')).toContain('Only the people who run dba.example, and the software and AI agents they authorize, can read it');
  });
  it('sends nothing on a no, to the offer or to the report itself', async () => {
    const offered = await session(['n']);
    expect(await offered.report({ offer: true })).toBeNull();
    expect(offered.said).toEqual([]);
    const shown = await session(['', '']);
    expect(await shown.report()).toBeNull();
    expect(shown.said.at(-1)).toBe('Not sent.');
    expect([...offered.reports, ...shown.reports]).toEqual([]);
  });
  it('asks nothing where the server takes no reports or cannot be reached', async () => {
    for (const how of [{ settings: null }, { offline: true }]) {
      const t = await session([], how);
      expect(await t.report({ offer: true })).toBeNull();
      expect([t.asked, t.said]).toEqual([[], []]);
    }
    const t = await session([], { settings: null });
    await t.report();
    expect(t.said).toEqual(['dba.example takes no problem reports.']);
  });
});

it('asks only a person at a terminal', async () => {
  const tty = { isTTY: true };
  expect(terminal({ input: tty, output: tty, env: {} })).not.toBeNull();
  for (const without of [{ input: {}, output: tty, env: {} }, { input: tty, output: {}, env: {} }, { input: tty, output: tty, env: { CI: 'true' } }]) expect(terminal(without)).toBeNull();
  const dba = new URL('./dba.js', import.meta.url).pathname;
  await expect(promisify(execFile)(process.execPath, [dba, 'report'])).rejects.toMatchObject({ stderr: expect.stringContaining('needs a terminal') });
});
