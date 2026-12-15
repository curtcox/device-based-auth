import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyJws, decodeJws, verifyProof, jwkThumbprint } from '../verify/src/index.js';
import {
  generateDeviceKeyPair, exportPublicJwk, buildEnrollRequest,
  publishToHashbin, watchWithCronly, pollSubethaTopic, cleanPageUrl
} from './core.js';

// task B16 GO11 §15.3: Manifest V3 Chrome extension tests.

const DIR = dirname(fileURLToPath(import.meta.url));

describe('Chrome extension (GO11 §15.3)', () => {
  it('ships a valid Manifest V3 manifest with minimal permissions and real referenced files', () => {
    const manifest = JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8'));
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.action?.default_popup).toBe('popup.html');
    expect(existsSync(join(DIR, manifest.action.default_popup))).toBe(true);
    expect(manifest.background?.service_worker).toBe('service-worker.js');
    expect(manifest.background?.type).toBe('module');
    expect(existsSync(join(DIR, manifest.background.service_worker))).toBe(true);
    expect(manifest.icons).toBeUndefined();
    expect(manifest.host_permissions).not.toContain('<all_urls>');
    expect(manifest.host_permissions).toEqual([
      'https://devicebasedauth.org/*',
      'https://hashbin.org/*',
      'https://cronly.org/*',
      'https://subetha.us/*'
    ]);
    // No inline <script> in popup.html (strict MV3 CSP).
    const html = readFileSync(join(DIR, 'popup.html'), 'utf8');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
  });

  it('generates a non-extractable ES256 keypair and signs a verifiable dba-enroll+jwt', async () => {
    const keyPair = await generateDeviceKeyPair();
    expect(keyPair.privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('jwk', keyPair.privateKey)).rejects.toThrow();

    const jws = await buildEnrollRequest({ keyPair, name: 'Test Chrome' });
    const decoded = decodeJws(jws);
    expect(decoded.header.typ).toBe('dba-enroll+jwt');
    expect(decoded.payload.key_protection).toBe('webcrypto-non-extractable');
    expect(decoded.payload.aud).toEqual(['hashbin.org', 'cronly.org', 'subetha.us']);

    const verified = await verifyJws(jws, decoded.header.jwk);
    expect(verified.payload.name).toBe('Test Chrome');
  });

  it('signs DPoP proofs (with 401 nonce retry) for hashbin publish, cronly watch, and subetha polling', async () => {
    const keyPair = await generateDeviceKeyPair();
    const pubJwk = await exportPublicJwk(keyPair.publicKey);
    const jkt = await jwkThumbprint(pubJwk);
    const credential = 'fake.dba.credential';
    let nonceAsked = false;
    const seen = [];

    const fetcher = async (url, init = {}) => {
      const proof = init.headers.DPoP;
      const authz = init.headers.Authorization;
      expect(authz).toBe(`DBA ${credential}`);
      if (!nonceAsked && String(url).includes('hashbin.org')) {
        nonceAsked = true;
        return new Response(JSON.stringify({ code: 'use_dpop_nonce' }), { status: 401, headers: { 'DPoP-Nonce': 'nonce-123' } });
      }
      const checked = await verifyProof(proof, {
        jkt,
        method: init.method,
        url: String(url),
        credential,
        ...(String(url).includes('hashbin.org') ? { nonce: 'nonce-123' } : {})
      });
      expect(checked.jkt).toBe(jkt);
      seen.push({ url: String(url), method: init.method, body: init.body });
      if (String(url).includes('hashbin.org')) return Response.json({ cid: 'cid_1', url: 'https://hashbin.org/cid_1' });
      if (String(url).includes('cronly.org')) return Response.json({ id: 'job_1', name: 'Watch: Example' });
      expect(String(url)).toBe('https://subetha.us/@ops/alerts/json?poll=1&since=msg_0');
      return new Response('{"id":"msg_1","event":"message","topic":"@ops/alerts","title":"Ops","message":"Alert!"}\n{"event":"keepalive"}\n', { headers: { 'Content-Type': 'application/x-ndjson' } });
    };

    const pub = await publishToHashbin({
      keyPair, credential, pageUrl: 'https://example.com/post', title: 'Post', selection: 'Quoted text', fetcher
    });
    expect(pub.url).toBe('https://hashbin.org/cid_1');
    expect(seen[0].body).toContain('Quoted text');
    expect(seen[0].body).toContain('https://example.com/post');

    const job = await watchWithCronly({
      keyPair, credential, pageUrl: 'https://example.com/status', title: 'Status', fetcher
    });
    expect(job.id).toBe('job_1');

    const items = await pollSubethaTopic({
      keyPair, credential, topic: '@ops/alerts', sinceId: 'msg_0', fetcher
    });
    expect(items).toEqual([{ id: 'msg_1', title: 'Ops', body: 'Alert!' }]);
    await expect(pollSubethaTopic({ keyPair, credential, topic: 'ops-alerts', fetcher })).rejects.toThrow(/@handle\/name/);

    expect(() => cleanPageUrl('chrome://extensions')).toThrow(/http/);
    expect(() => cleanPageUrl('javascript:alert(1)')).toThrow(/http/);
  });
});
