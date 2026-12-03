import { describe, it, expect } from 'vitest';
import { DIRECTORY_FORMS, directoryFormFor, directoryBody, syncRows } from '../frontend/js/directory-form.js';

// STATUS B17 VX7 G6: the dashboard's group sync panel shows on links that can carry a sync, sends
// what the API takes, and reads a sync's state as counts only.

const { google, microsoft } = DIRECTORY_FORMS;

describe('dashboard group sync form', () => {
  it('shows only on Google workspace links and Azure graph links', () => {
    expect(directoryFormFor({ provider: 'google', kinds: ['vertex', 'workspace'] })).toBe(google);
    expect(directoryFormFor({ provider: 'google', kinds: ['vertex'] })).toBeNull();
    expect(directoryFormFor({ provider: 'microsoft', kinds: ['graph'] })).toBe(microsoft);
    expect(directoryFormFor({ provider: 'microsoft', kinds: ['foundry'] })).toBeNull();
    expect(directoryFormFor({ provider: 'openai', kinds: ['responses'] })).toBeNull();
    expect(directoryFormFor({ provider: 'microsoft' })).toBeNull();
  });

  it('sends the groups as a list, with the admin only for Google', () => {
    expect(directoryBody(microsoft, { groups: ' a-1\nb-2, c-3\n\n', admin: 'x@y.z' })).toEqual({ groups: ['a-1', 'b-2', 'c-3'] });
    expect(directoryBody(google, { groups: 'sre@example.com', admin: ' admin@example.com ' })).toEqual({ admin: 'admin@example.com', groups: ['sre@example.com'] });
  });

  it('reads a sync as counts, never members', () => {
    const when = n => `t${n}`;
    expect(syncRows(microsoft, { status: 'off' }, when)).toEqual([['Status', 'off']]);
    expect(syncRows(microsoft, {
      status: 'live', tenant_id: 'tid', last_sync_at: 5, next_sync_at: 9,
      groups: [{ id: 'g1', name: 'SRE', members: 1 }, { id: 'g2', name: '', members: 1200, incomplete: true }, { id: 'g3', members: null }]
    }, when)).toEqual([
      ['Status', 'on'], ['Tenant', 'tid'],
      ['Group g1', 'SRE · 1 active member'], ['Group g2', '1200 active members (more than DBA reads; the rest are skipped)'], ['Group g3', 'not read yet'],
      ['Last read', 't5'], ['Next read', 't9']
    ]);
    expect(syncRows(google, { status: 'stopped', stopped_reason: 'directory_refused', customer_id: 'C123', admin: 'a@b.c', groups: [{ id: 'abc', email: 'sre@b.c', members: 2 }] }, when)).toEqual([
      ['Status', 'stopped'], ['Stopped because', 'directory_refused'], ['Workspace customer', 'C123'], ['Read as', 'a@b.c'],
      ['Group abc', 'sre@b.c · 2 active members'], ['Last read', 'not yet']
    ]);
  });
});

describe('dashboard GitHub team sync form', () => {
  it('shows on organisation installations only and names teams by slug', () => {
    const { github } = DIRECTORY_FORMS;
    expect(directoryFormFor({ provider: 'github', kinds: ['org'] })).toBe(github);
    expect(directoryFormFor({ provider: 'github', kinds: ['user'] })).toBeNull();
    expect(directoryBody(github, { groups: 'Core\nreviewers' })).toEqual({ groups: ['Core', 'reviewers'] });
    expect(syncRows(github, { status: 'live', org_id: '9', groups: [{ id: '7', slug: 'core', members: 2 }] })).toContainEqual(['Group 7', 'core · 2 active members']);
  });
});
