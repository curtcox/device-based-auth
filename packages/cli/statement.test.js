import { it, expect, vi } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPair, exportPublicJwk, jwkThumbprint, issuerSigner, signCredential, verifyStatement, decodeJws } from '../verify/src/index.js';
import { statement } from './commands/credential.js';

// `dba statement` (^g6-statements): the payload file, or stdin, signed by the profile's key.
it('dba statement signs a payload for one of the credential audiences', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dba-statement-'));
  try {
    const pair = await generateKeyPair(true);
    const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const publicJwk = await exportPublicJwk(pair.publicKey);
    const issuer = await generateKeyPair(true);
    const signer = await issuerSigner({ kid: 'k1', jwk: await crypto.subtle.exportKey('jwk', issuer.privateKey) });
    const iat = Math.floor(Date.now() / 1000);
    const payload = { iss: 'https://devicebasedauth.org', sub: 'dev_12345678', acct: 'a', aud: ['notjustme.us'], cid: 'crd_12345678', jti: 'crd_12345678.1', iat, nbf: iat, exp: iat + 3600, cnf: { jkt: await jwkThumbprint(publicJwk) }, grants: [{ actions: ['notjustme:approve'] }], status: { status_list: { idx: 1, uri: 'https://devicebasedauth.org/status/v1/lists/0' } }, ver: 1 };
    const paths = { dir, key: join(dir, 'key.json'), credential: join(dir, 'credential.jwt') };
    await writeFile(paths.key, JSON.stringify({ public_jwk: publicJwk, private_jwk: privateJwk }));
    await writeFile(paths.credential, `${await signCredential(payload, signer)}\n`);
    await writeFile(join(dir, 'approval.json'), JSON.stringify({ request: 'abc', answer: 'approve' }));
    const profile = { paths, autoRenew: false };
    const lines = [];
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(text => { lines.push(String(text).trim()); return true; });
    try {
      await statement(profile, { options: { aud: 'notjustme.us', payload: join(dir, 'approval.json') } });
      await statement(profile, { options: { aud: 'notjustme.us', payload: '-' } }, { readStdin: async () => '{"answer":"deny"}' });
    } finally { write.mockRestore(); }
    expect((await verifyStatement(lines[0], { credential: payload, audience: 'notjustme.us' })).payload).toMatchObject({ request: 'abc', answer: 'approve', aud: 'notjustme.us' });
    expect(decodeJws(lines[1]).payload.answer).toBe('deny');
    await expect(statement(profile, { options: { aud: 'hashbin.org' } })).rejects.toThrow(/not valid for hashbin.org/);
    await expect(statement(profile, { options: {} })).rejects.toThrow(/Usage/);
    await expect(statement(profile, { options: { aud: 'notjustme.us', payload: '-' } }, { readStdin: async () => 'nope' })).rejects.toThrow(/JSON object/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
