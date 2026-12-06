import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  WINGET_PACKAGE_ID,
  buildWindowsAgentManifest,
  buildWingetManifests
} from './windows-agent.js';

// STATUS B15 MS12 §12.5: winget package manifests & Windows On-Device Agent Registry manifest.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const WINGET_DIR = join(ROOT, 'packaging/winget/manifests/d/DeviceBasedAuth/DBA/0.1.0');

describe('Windows winget and On-Device Agent Registry (B15 MS12 §12.5)', () => {
  it('builds a valid Windows On-Device Agent Registry manifest for dba mcp', () => {
    const gw = buildWindowsAgentManifest({ site: 'gateway' });
    expect(gw.package_id).toBe(WINGET_PACKAGE_ID);
    expect(gw.server_id).toBe('org.devicebasedauth.mcp.gateway');
    expect(gw.transport).toEqual({ type: 'stdio', command: 'dba', args: ['mcp', '--site', 'gateway'] });
    expect(gw.security.key_protection).toBe('windows-tpm-or-dpapi');
    expect(gw.security.approval_origin).toBe('https://devicebasedauth.org');

    const named = buildWindowsAgentManifest({ site: 'hashbin', profile: 'work' });
    expect(named.transport.args).toEqual(['--profile', 'work', 'mcp', '--site', 'hashbin']);

    expect(() => buildWindowsAgentManifest({ site: 'evil' })).toThrow(/Unsupported MCP site/);
    expect(() => buildWindowsAgentManifest({ profile: '../bad' })).toThrow(/1–64 safe/);
  });

  it('keeps committed winget-pkgs manifests in sync with buildWingetManifests()', () => {
    const generated = buildWingetManifests({ version: '0.1.0' });
    for (const [filename, expected] of Object.entries(generated)) {
      const actual = readFileSync(join(WINGET_DIR, filename), 'utf8');
      expect(actual).toBe(expected);
    }
    expect(() => buildWingetManifests({ installerUrl: 'http://insecure.example/a.zip' })).toThrow(/https/);
    expect(() => buildWingetManifests({ sha256: 'short' })).toThrow(/64 hex/);
  });
});
