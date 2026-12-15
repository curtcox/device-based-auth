import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyJws, decodeJws, verifyProof, jwkThumbprint } from '../verify/src/index.js';
import {
  generateAddinKeyPair, exportPublicJwk, buildAddinEnrollRequest,
  serializeExcelRangeCsv, publishOfficeContent, publishExcelRange,
  notifyOutlookMessage, scheduleOutlookFollowUp,
  excelDbaBalance, excelCronlyNextRun, excelHashbinUrl
} from './core.js';

// task B15 MS9 §14: Microsoft 365 Office add-in tests.

const DIR = dirname(fileURLToPath(import.meta.url));

describe('Microsoft 365 Office Add-in (B15 MS9 §14)', () => {
  it('ships a valid unified manifest, Excel custom functions metadata, and no-inline-script taskpane', () => {
    const manifest = JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8'));
    expect(manifest.manifestVersion).toBe('1.17');
    expect(manifest.validDomains).toContain('office.devicebasedauth.org');
    expect(manifest.validDomains).toContain('devicebasedauth.org');
    expect(manifest.extensions[0].requirements.scopes).toEqual(['document', 'presentation', 'workbook', 'mail']);

    const fnMeta = JSON.parse(readFileSync(join(DIR, 'functions.json'), 'utf8'));
    expect(fnMeta.functions.map(f => f.name)).toEqual(['DBA.BALANCE', 'CRONLY.NEXTRUN', 'HASHBIN.URL']);

    const html = readFileSync(join(DIR, 'taskpane.html'), 'utf8');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
  });

  it('generates a non-extractable ES256 keypair and verifiable enrollment JWT', async () => {
    const keyPair = await generateAddinKeyPair();
    expect(keyPair.privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('jwk', keyPair.privateKey)).rejects.toThrow();

    const jwt = await buildAddinEnrollRequest({ keyPair });
    const decoded = decodeJws(jwt);
    expect(decoded.header.typ).toBe('dba-enroll+jwt');
    const verified = await verifyJws(jwt, decoded.header.jwk);
    expect(verified.payload.key_protection).toBe('webcrypto-non-extractable');
  });

  it('publishes Word/Excel content with DPoP proof, 401 nonce retry, and signed provenance', async () => {
    const keyPair = await generateAddinKeyPair();
    const pubJwk = await exportPublicJwk(keyPair.publicKey);
    const jkt = await jwkThumbprint(pubJwk);
    const credential = 'fake.office.cred';
    const calls = [];
    let nonceSent = false;

    const fetcher = async (url, init = {}) => {
      const headers = new Headers(init.headers || {});
      const proof = headers.get('DPoP');
      const checked = await verifyProof(proof, {
        method: init.method,
        url,
        credential,
        expectedJkt: jkt,
        expectedNonce: nonceSent ? 'nonce-office-1' : undefined
      });
      if (!nonceSent && url.includes('/api/content')) {
        nonceSent = true;
        return new Response(JSON.stringify({ error: 'use nonce' }), { status: 401, headers: { 'DPoP-Nonce': 'nonce-office-1' } });
      }
      expect(checked.jkt).toBe(jkt);
      calls.push({ url, method: init.method, body: init.body });
      if (url.endsWith('/api/content')) return Response.json({ cid: '256t_excel_1' });
      if (url.endsWith('/api/v1/provenance')) return Response.json({ statement: 'signed.prov.jwt' });
      return new Response('not found', { status: 404 });
    };

    expect(serializeExcelRangeCsv([['Item', 'Notes'], ['A', 'hello, "world"']])).toBe('Item,Notes\r\nA,"hello, ""world"""');

    const res = await publishExcelRange({
      sheetName: 'Q4',
      address: 'A1:B2',
      values: [['Metric', 'USD'], ['Revenue', 42]],
      keyPair,
      credential,
      fetcher
    });
    expect(res.sourceKind).toBe('microsoft.excel');
    expect(res.published.cid).toBe('256t_excel_1');
    expect(res.provenance.statement).toBe('signed.prov.jwt');
    const provReq = JSON.parse(calls.find(c => c.url.endsWith('/api/v1/provenance')).body);
    expect(provReq.source.kind).toBe('microsoft.excel');
    expect(provReq.source.sheet).toBe('Q4');

    const wordRes = await publishOfficeContent({
      host: 'word', title: 'Spec', content: '# Spec', keyPair, credential, fetcher
    });
    expect(wordRes.sourceKind).toBe('microsoft.word');
  });

  it('omits Outlook message body by default unless explicitly opted in', async () => {
    const keyPair = await generateAddinKeyPair();
    const sent = [];
    const fetcher = async (url, init = {}) => {
      expect(init.headers.Authorization).toBe('DBA cred');
      sent.push({ url, body: JSON.parse(init.body) });
      return Response.json({ ok: true });
    };

    await notifyOutlookMessage({
      itemId: 'AAMkAD-1', subject: 'Invoice', bodyText: 'TOP SECRET', topic: '@alice/alerts',
      keyPair, credential: 'cred', fetcher
    });
    expect(sent[0].url).toBe('https://subetha.us/');
    expect(sent[0].body).toEqual({ topic: '@alice/alerts', title: 'Invoice', message: 'Outlook message: Invoice', tags: ['outlook'], outlook: { item_id: 'AAMkAD-1' } });
    expect(JSON.stringify(sent[0].body)).not.toContain('TOP SECRET');
    await expect(notifyOutlookMessage({ itemId: 'x', topic: 'alerts', keyPair, credential: 'cred', fetcher })).rejects.toThrow(/@handle\/name/);

    await scheduleOutlookFollowUp({
      itemId: 'AAMkAD-2', subject: 'Renew', bodyText: 'PRIVATE', schedule: '0 9 * * 1',
      keyPair, credential: 'cred', fetcher
    });
    expect(sent[1].body.metadata.item_id).toBe('AAMkAD-2');
    expect(sent[1].body.metadata.body).toBeUndefined();

    await notifyOutlookMessage({
      itemId: 'AAMkAD-3', subject: 'Share', includeBody: true, bodyText: 'Chosen excerpt', topic: '@alice/alerts',
      keyPair, credential: 'cred', fetcher
    });
    expect(sent[2].body.message).toBe('Chosen excerpt');
  });

  it('evaluates Excel custom functions DBA.BALANCE, CRONLY.NEXTRUN, and HASHBIN.URL', async () => {
    const keyPair = await generateAddinKeyPair();
    const fetcher = async url => {
      if (url.endsWith('/api/v1/account')) return Response.json({ balance_microdollars: 12_500_000 });
      if (url.includes('/api/public/jobs/nightly')) return Response.json({ next_run: '2026-12-07T02:00:00Z' });
      if (url.includes('/api/aliases/handbook')) return Response.json({ cid: '256t_handbook' });
      return new Response('not found', { status: 404 });
    };
    expect(await excelDbaBalance({ keyPair, credential: 'cred', fetcher })).toBe(12.5);
    expect(await excelCronlyNextRun('nightly', { fetcher })).toBe('2026-12-07T02:00:00Z');
    expect(await excelHashbinUrl('handbook', { fetcher })).toBe('https://hashbin.org/256t_handbook');
    await expect(excelHashbinUrl('bad/alias?x=1', { fetcher })).rejects.toThrow(/Invalid HashBin alias/);
  });
});
