import { describe, it, expect } from 'vitest';
import { loadSkills, parseArgs, publishSkills } from './publish-skills.mjs';

// STATUS B17 VX8: scripts/publish-skills.mjs uploads the shared packages/plugin/skills/ source
// to Anthropic's Agent Skills API or OpenAI's Skills API without touching live endpoints in tests.

describe('publish-skills (VX8)', () => {
  it('loads and validates every checked-in plugin skill from the single source', () => {
    const skills = loadSkills();
    expect(skills.length).toBeGreaterThanOrEqual(5);
    expect(skills.map(s => s.name)).toContain('notify-with-subetha');
    for (const s of skills) {
      expect(s.title.length).toBeGreaterThan(0);
      expect(s.bytes).toBeGreaterThan(0);
      expect(s.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(() => loadSkills(undefined, ['no-such-skill'])).toThrow(/Unknown skill/);
  });

  it('parses CLI flags and refuses invalid providers, URLs and update combinations', () => {
    expect(parseArgs(['--provider', 'anthropic', '--dry-run', '--skill', 'notify-with-subetha'])).toMatchObject({
      provider: 'anthropic', dryRun: true, skills: ['notify-with-subetha'], baseUrl: 'https://api.anthropic.com'
    });
    expect(parseArgs(['--provider', 'openai', '--base-url', 'http://127.0.0.1:9999/'])).toMatchObject({
      provider: 'openai', baseUrl: 'http://127.0.0.1:9999'
    });
    expect(() => parseArgs(['--provider', 'unknown'])).toThrow(/--provider/);
    expect(() => parseArgs(['--provider', 'anthropic', '--base-url', 'http://evil.example'])).toThrow(/https:\/\//);
    expect(() => parseArgs(['--provider', 'openai', '--update', 'skl_123'])).toThrow(/exactly one --skill/);
  });

  it('dry-runs both providers without requiring credentials or network calls', async () => {
    const called = [];
    const fetchImpl = async () => { called.push(true); return Response.json({}); };
    const anthropic = await publishSkills({ provider: 'anthropic', dryRun: true }, { fetchImpl, env: {} });
    expect(anthropic.dry_run).toBe(true);
    expect(anthropic.skills[0].endpoint).toBe('https://api.anthropic.com/v1/skills');
    const openai = await publishSkills({ provider: 'openai', dryRun: true, skills: ['notify-with-subetha'], updateId: 'skl_abc123' }, { fetchImpl, env: {} });
    expect(openai.skills).toHaveLength(1);
    expect(openai.skills[0].endpoint).toBe('https://api.openai.com/v1/skills/skl_abc123/versions');
    expect(openai.skills[0].archive_bytes).toBeGreaterThan(0);
    expect(called).toHaveLength(0);
  });

  it('uploads multipart SKILL.md to Anthropic (API key or Bearer link token) and ZIP bundles to OpenAI', async () => {
    const seen = [];
    const fetchImpl = async (url, init) => {
      const entries = [];
      for (const [k, v] of init.body.entries()) {
        entries.push(v instanceof File ? { field: k, name: v.name, type: v.type, bytes: new Uint8Array(await v.arrayBuffer()) } : { field: k, value: v });
      }
      seen.push({ url, method: init.method, headers: init.headers, entries });
      return Response.json({ id: 'skl_test_1', version: 'v1' });
    };

    // Anthropic create with x-api-key.
    const a1 = await publishSkills(
      { provider: 'anthropic', skills: ['notify-with-subetha'] },
      { fetchImpl, env: { ANTHROPIC_API_KEY: 'sk-ant-test' } }
    );
    expect(a1.results[0]).toMatchObject({ name: 'notify-with-subetha', id: 'skl_test_1', version: 'v1' });
    expect(seen[0].url).toBe('https://api.anthropic.com/v1/skills');
    expect(seen[0].headers['x-api-key']).toBe('sk-ant-test');
    expect(seen[0].headers['anthropic-beta']).toBe('skills-2025-10-02');
    expect(seen[0].entries.find(e => e.field === 'display_title')?.value).toBe('Notify with subetha');
    const fileEntry = seen[0].entries.find(e => e.field === 'files[]');
    expect(fileEntry.name).toBe('notify-with-subetha/SKILL.md');
    expect(new TextDecoder().decode(fileEntry.bytes)).toContain('name: notify-with-subetha');

    // Anthropic version update with DBA_SKILL_TOKEN (Bearer).
    await publishSkills(
      { provider: 'anthropic', skills: ['notify-with-subetha'], updateId: 'skl_test_1' },
      { fetchImpl, env: { DBA_SKILL_TOKEN: 'bearer-tok' } }
    );
    expect(seen[1].url).toBe('https://api.anthropic.com/v1/skills/skl_test_1/versions');
    expect(seen[1].headers.Authorization).toBe('Bearer bearer-tok');
    expect(seen[1].entries.find(e => e.field === 'display_title')).toBeUndefined();

    // OpenAI upload sends a valid deterministic ZIP archive.
    const o1 = await publishSkills(
      { provider: 'openai', skills: ['notify-with-subetha'] },
      { fetchImpl, env: { OPENAI_API_KEY: 'sk-openai-test' } }
    );
    expect(o1.results[0]).toMatchObject({ name: 'notify-with-subetha', id: 'skl_test_1' });
    expect(seen[2].url).toBe('https://api.openai.com/v1/skills');
    expect(seen[2].headers.Authorization).toBe('Bearer sk-openai-test');
    const zipEntry = seen[2].entries.find(e => e.field === 'files');
    expect(zipEntry.name).toBe('notify-with-subetha.zip');
    expect(zipEntry.type).toBe('application/zip');
    // ZIP magic bytes: PK\x03\x04
    expect([...zipEntry.bytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });

  it('refuses missing credentials and surfaces vendor errors cleanly', async () => {
    await expect(publishSkills({ provider: 'anthropic' }, { env: {} })).rejects.toThrow(/ANTHROPIC_API_KEY/);
    await expect(publishSkills({ provider: 'openai' }, { env: {} })).rejects.toThrow(/OPENAI_API_KEY/);
    const failFetch = async () => Response.json({ error: { message: 'quota exceeded' } }, { status: 429 });
    await expect(publishSkills({ provider: 'openai', skills: ['notify-with-subetha'] }, { fetchImpl: failFetch, env: { OPENAI_API_KEY: 'sk-test' } }))
      .rejects.toThrow(/HTTP 429.*quota exceeded/);
  });
});
