import { describe, it, expect } from 'vitest';
import { checkEnhanceSource, formatEnhanceReport, PORTING_RULES } from './enhance.js';

// STATUS B17 VX12: unified porting and secret checker for hashbin.org enhancements.

describe('enhance-check porting table (VX12)', () => {
  it('passes clean standalone HTML that uses the DBA embeddable frame', () => {
    const clean = `<!doctype html>
<script type="module">
import { connect } from 'https://devicebasedauth.org/frame/v1.1/client.js';
const frame = await connect({ manifest: '/.well-known/dba-app.json' });
await frame.fetch('https://hashbin.org/api/balance');
</script>`;
    const report = checkEnhanceSource(clean, 'index.html');
    expect(report).toMatchObject({ ok: true, errors: 0, warnings: 0, findings: [] });
    expect(formatEnhanceReport([report])).toContain('OK: 1 file checked');
  });

  it('refuses embedded vendor and DBA secrets without echoing the secret value', () => {
    const anthropicKey = 'sk-ant-api03-' + 'A'.repeat(24);
    const openaiKey = 'sk-proj-' + 'B'.repeat(24);
    const googleKey = 'AIza' + 'C'.repeat(35);
    const githubKey = 'ghp_' + 'D'.repeat(36);
    const dbaKey = 'dbag_' + 'E'.repeat(24);
    const source = [
      `const a = "${anthropicKey}";`,
      `const b = "${openaiKey}";`,
      `const c = "${googleKey}";`,
      `const d = "${githubKey}";`,
      `const e = "${dbaKey}";`,
      `const GEMINI_API_KEY = "not_a_real_secret_value_1234";`
    ].join('\n');
    const report = checkEnhanceSource(source, 'bad.js');
    expect(report.ok).toBe(false);
    expect(report.errors).toBe(6);
    const ids = report.findings.filter(f => f.severity === 'error').map(f => f.id);
    expect(ids).toEqual(['secret.anthropic', 'secret.openai', 'secret.google', 'secret.github', 'secret.dba', 'secret.env_literal']);
    const text = formatEnhanceReport([report]);
    for (const secret of [anthropicKey, openaiKey, googleKey, githubKey, dbaKey]) {
      expect(text).not.toContain(secret);
    }
  });

  it('flags Claude, ChatGPT, MCP Apps, AI Studio and direct vendor runtime calls with porting guidance', () => {
    const source = [
      'await window.storage.set("k", "v");',
      'await window.openai.callTool("balance", {});',
      'parent.postMessage({ method: "ui/callTool" }, "*");',
      'const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });',
      'fetch("https://api.anthropic.com/v1/messages");',
      'fetch("https://claude.ai/api/foo");'
    ].join('\n');
    const report = checkEnhanceSource(source, 'artifact.html');
    expect(report.ok).toBe(true); // warnings only, no embedded secrets
    expect(report.errors).toBe(0);
    const ids = report.findings.map(f => f.id);
    expect(ids).toEqual(expect.arrayContaining(['claude.runtime', 'openai.widget', 'mcp_apps.bridge', 'google.gemini_client', 'vendor.direct_api', 'vendor.origin_fetch']));
    expect(PORTING_RULES.every(r => r.replacement.length > 10)).toBe(true);
    expect(formatEnhanceReport([report])).toContain('WARN [claude.runtime]');
  });
});
