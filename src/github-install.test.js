import { describe, it, expect } from 'vitest';
import { installUrl, installReturn } from '../frontend/js/github-install.js';

// STATUS B12 GH1: the dashboard's GitHub page adds its state to the install address and reads
// GitHub's return; anything else in the address is not an install return.

describe('GitHub App install round trip', () => {
  it('adds the state to the install address', () => {
    const url = new URL(installUrl('https://github.com/apps/dba/installations/new', 'abc'));
    expect(url.origin + url.pathname).toBe('https://github.com/apps/dba/installations/new');
    expect(url.searchParams.get('state')).toBe('abc');
  });

  it('reads an install return and ignores other addresses', () => {
    expect(installReturn('?installation_id=42&setup_action=install&code=c0de&state=s')).toEqual({ installationId: '42', setupAction: 'install', code: 'c0de', state: 's', error: null });
    expect(installReturn('?setup_action=request')).toMatchObject({ installationId: null, setupAction: 'request' });
    expect(installReturn('?installation_id=42&error=access_denied&state=s')).toMatchObject({ code: null, error: 'access_denied' });
    expect(installReturn('?code=x&state=y')).toBeNull();
    expect(installReturn('?installation_id=../x&code=c')).toBeNull();
    expect(installReturn('')).toBeNull();
  });
});
