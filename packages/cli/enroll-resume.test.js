import { expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enroll } from './commands/enroll.js';
import { configPaths } from './args.js';
import { createClient } from './client.js';
import { ApiError } from './errors.js';
import { testEnv, call, worker, ORIGIN } from '../../test-utils/env.js';

it.each([undefined, '345600'])('resumes the same enrollment and key with wait preference %s', async wait => {
  const dir = await mkdtemp(join(tmpdir(), 'dba-enroll-resume-'));
  const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const notes = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  try {
    const env = await testEnv();
    const client = createClient({ origin: ORIGIN, fetch: (url, init) => worker.fetch(new Request(url, init), env) });
    let interrupted = true, starts = 0, approvalSeconds;
    const profile = { paths: configPaths({ env: { DBA_HOME: dir }, profile: 'launch' }), origin: ORIGIN, config: {}, secrets: null,
      client: { request: async (method, path, options) => {
        if (method === 'GET' && interrupted) throw new ApiError('Simulated process interruption', 'test_interruption');
        const result = await client.request(method, path, options);
        if (method === 'POST') { starts++; approvalSeconds = options.body.approval_timeout_seconds; result.interval = 0.001; }
        return result;
      } } };
    const options = { aud: ['tally.devicebasedauth.org'], action: ['tally:statement:read'], 'key-store': 'file', ...(wait ? { wait } : {}) };
    await expect(enroll(profile, { options })).rejects.toMatchObject({ code: 'test_interruption' });
    expect(approvalSeconds).toBe(wait ? 345600 : 900);
    const key = await readFile(profile.paths.key, 'utf8');
    const pending = JSON.parse(await readFile(profile.paths.pending, 'utf8'));
    expect(pending.kind).toBe('enroll');
    expect((await stat(profile.paths.pending)).mode & 0o777).toBe(0o600);
    await expect(enroll(profile, { options })).rejects.toThrow(/pending request/);
    const approved = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request: pending.start.request } });
    expect(approved.status).toBe(200);
    interrupted = false;
    await enroll(profile, { options: { resume: true } });
    expect(starts).toBe(1);
    expect(await readFile(profile.paths.key, 'utf8')).toBe(key);
    expect((await readFile(profile.paths.credential, 'utf8')).trim()).toBe(approved.body.credential);
    await expect(readFile(profile.paths.pending)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { output.mockRestore(); notes.mockRestore(); await rm(dir, { recursive: true, force: true }); }
});
