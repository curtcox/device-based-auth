import { describe, it, expect } from 'vitest';
import {
  HASHBIN_COPILOT_SCHEMA,
  buildCopilotConnection,
  mapEntraAcl,
  buildCopilotExternalItem
} from './copilot-connector.js';
import microsoftPlatform from './microsoft.js';

describe('Microsoft Copilot connector for HashBin (B15 MS7 §10.4)', () => {
  it('builds a valid externalConnection and semantic schema', () => {
    const conn = buildCopilotConnection({ id: 'hashbinDocs01', name: 'HashBin Runbooks' });
    expect(conn.id).toBe('hashbinDocs01');
    expect(conn.enabledContentExperiences).toEqual(['search']);
    expect(HASHBIN_COPILOT_SCHEMA.properties.find(p => p.name === 'title').labels).toEqual(['title']);
    expect(() => buildCopilotConnection({ id: 'MicrosoftReserved' })).toThrow(/Microsoft/);
    expect(() => buildCopilotConnection({ id: 'bad-id!' })).toThrow(/3–32 alphanumeric/);
  });

  it('maps Entra user/group/everyone ACLs and rejects invalid or grantless ACLs', () => {
    const userId = '11111111-2222-3333-4444-555555555555';
    const groupId = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
    const acl = mapEntraAcl([
      { type: 'group', value: groupId, accessType: 'grant' },
      { type: 'user', value: userId, accessType: 'deny' }
    ]);
    expect(acl).toEqual([
      { type: 'group', value: groupId.toLowerCase(), accessType: 'grant' },
      { type: 'user', value: userId, accessType: 'deny' }
    ]);
    expect(mapEntraAcl([{ type: 'everyone' }])).toEqual([{ type: 'everyone', value: 'everyone', accessType: 'grant' }]);
    expect(() => mapEntraAcl([])).toThrow(/1–100/);
    expect(() => mapEntraAcl([{ type: 'user', value: 'not-a-guid' }])).toThrow(/GUID/);
    expect(() => mapEntraAcl([{ type: 'user', value: userId, accessType: 'deny' }])).toThrow(/at least one grant/);
  });

  it('builds externalItem payloads with html/text content and matches Graph proxy routes', () => {
    const item = buildCopilotExternalItem({
      alias: 'ops-runbook',
      cid: '256t_abc123',
      url: 'https://hashbin.org/ops-runbook',
      title: 'Ops Runbook',
      content: '<h1>Runbook</h1>',
      contentType: 'text/html',
      updatedAt: '2026-12-06T12:00:00Z',
      acl: [{ type: 'group', value: '11111111-2222-3333-4444-555555555555' }]
    });
    expect(item.id).toBe('ops-runbook');
    expect(item.content).toEqual({ type: 'html', value: '<h1>Runbook</h1>' });
    expect(item.properties.cid).toBe('256t_abc123');

    const connMatch = microsoftPlatform.matchRequest('POST', 'external/connections', new URLSearchParams());
    expect(connMatch.action).toBe('ms:copilot:connections');
    expect(connMatch.permissions).toEqual({ 'ExternalConnection.ReadWrite.OwnedBy': true });

    const schemaMatch = microsoftPlatform.matchRequest('PATCH', 'external/connections/hashbinDocs01/schema', new URLSearchParams());
    expect(schemaMatch.action).toBe('ms:copilot:connections');
    expect(schemaMatch.resources).toEqual(['connection:hashbinDocs01']);

    const itemMatch = microsoftPlatform.matchRequest('PUT', 'external/connections/hashbinDocs01/items/ops-runbook', new URLSearchParams());
    expect(itemMatch.action).toBe('ms:copilot:items');
    expect(itemMatch.resources).toEqual(['connection:hashbinDocs01']);
    expect(itemMatch.permissions).toEqual({ 'ExternalItem.ReadWrite.OwnedBy': true });
  });
});
