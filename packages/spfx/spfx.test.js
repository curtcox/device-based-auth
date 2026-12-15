import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyProof, jwkThumbprint } from '../verify/src/index.js';
import {
  SPFX_RECOMMENDED_GRANTS, isSharePointOrigin, validateSpfxGrants,
  buildHashbinEmbedConfig, loadCronlyStatusBoard, loadSubethaLiveTopic
} from './core.js';

// task B15 MS9 §14: SharePoint Framework (SPFx) web parts tests.

const DIR = dirname(fileURLToPath(import.meta.url));

describe('SharePoint SPFx web parts (B15 MS9 §14)', () => {
  it('declares all three web parts with *.sharepoint.com shared-origin metadata and read-only grants', () => {
    const manifest = JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8'));
    expect(manifest.sharedOrigin).toBe('*.sharepoint.com');
    expect(manifest.approvalOrigin).toBe('https://devicebasedauth.org');
    expect(manifest.webParts.map(w => w.alias)).toEqual([
      'HashbinEmbedWebPart', 'CronlyStatusWebPart', 'SubethaTopicWebPart'
    ]);
    expect(validateSpfxGrants(manifest.recommendedGrants)).toBe(true);
    expect(validateSpfxGrants(SPFX_RECOMMENDED_GRANTS)).toBe(true);
    expect(() => validateSpfxGrants([{ actions: ['hashbin:content:write'], resources: ['*'] }])).toThrow(/shared \*\.sharepoint\.com/);
  });

  it('recognizes *.sharepoint.com origins and builds sandboxed HashBin embed configs', () => {
    expect(isSharePointOrigin('https://contoso.sharepoint.com')).toBe(true);
    expect(isSharePointOrigin('https://sharepoint.com')).toBe(true);
    expect(isSharePointOrigin('http://contoso.sharepoint.com')).toBe(false);
    expect(isSharePointOrigin('https://evil-sharepoint.com')).toBe(false);

    const cfg = buildHashbinEmbedConfig({ target: 'release-notes' });
    expect(cfg.src).toBe('https://hashbin.org/release-notes');
    expect(cfg.sandbox).toBe('allow-scripts');
    expect(cfg.sandbox).not.toContain('allow-same-origin');
    expect(() => buildHashbinEmbedConfig({ target: '../escape' })).toThrow(/Invalid HashBin/);
  });

  it('loads Cronly status board and SubEtha live topic with verifiable DPoP proofs', async () => {
    const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
    const jkt = await jwkThumbprint({ kty, crv, x, y });
    const credential = 'fake.spfx.cred';

    const fetcher = async (url, init = {}) => {
      const headers = new Headers(init.headers || {});
      const checked = await verifyProof(headers.get('DPoP'), { method: 'GET', url, credential, expectedJkt: jkt });
      expect(checked.jkt).toBe(jkt);
      if (url.endsWith('/api/jobs')) {
        return Response.json({ jobs: [{ id: 'j1', name: 'Hourly check', enabled: true, last_status: 'ok', next_run: '2026-12-06T22:00:00Z' }] });
      }
      expect(headers.get('Authorization')).toBe(`DBA ${credential}`);
      if (url === 'https://subetha.us/@ops/deploys/json?poll=1&since=all') {
        return new Response('{"id":"m1","event":"message","time":1765054800,"topic":"@ops/deploys","message":"Deploy finished"}\n', { headers: { 'Content-Type': 'application/x-ndjson' } });
      }
      return new Response('not found', { status: 404 });
    };

    const board = await loadCronlyStatusBoard({ keyPair, credential, fetcher });
    expect(board).toEqual([{ id: 'j1', name: 'Hourly check', enabled: true, lastStatus: 'ok', nextRun: '2026-12-06T22:00:00Z' }]);

    const feed = await loadSubethaLiveTopic({ topic: '@ops/deploys', keyPair, credential, fetcher });
    expect(feed.topic).toBe('@ops/deploys');
    expect(feed.messages).toEqual([{ id: 'm1', timestamp: '2025-12-06T21:00:00.000Z', text: 'Deploy finished' }]);
    await expect(loadSubethaLiveTopic({ topic: 'bad topic', keyPair, credential, fetcher })).rejects.toThrow(/Topic must look like/);
  });
});
