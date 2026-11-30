import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { signWebBotAuth, verifyWebBotAuth, ed25519Thumbprint, KNOWN_AGENTS } from './web-bot-auth.js';

const vectors = JSON.parse(readFileSync(new URL('../../../spec/vectors/web-bot-auth.json', import.meta.url)));
const pick = (result, expected) => Object.fromEntries(Object.keys(expected).map(k => [k, result[k]]));

describe('Web Bot Auth vectors', () => {
  for (const v of vectors.verify) it(v.name, async () => {
    expect(pick(await verifyWebBotAuth(v.request, { directories: vectors.directories, now: v.now }), v.expected)).toEqual(v.expected);
  });
  it('key ids are the directory keys\' thumbprints', async () => {
    expect(await ed25519Thumbprint(vectors.directories['https://chatgpt.com'].keys[0])).toBe(vectors.keyids.chatgpt);
  });
});

describe('Web Bot Auth', () => {
  it('reads a Request and names the agent', async () => {
    const key = vectors.test_only_private_keys.chatgpt;
    const url = 'https://subetha.us/inbox';
    const signed = await signWebBotAuth({ url, agent: 'https://chatgpt.com', privateJwk: key, created: 100, expires: 400 });
    const result = await verifyWebBotAuth(new Request(url, { headers: signed }), { directories: vectors.directories, now: 200 });
    expect(result).toMatchObject({ ok: true, name: KNOWN_AGENTS['https://chatgpt.com'].name, vendor: 'openai', nonce: null });
  });
  it('accepts an extra known agent list', async () => {
    const key = vectors.test_only_private_keys.stranger;
    const signed = await signWebBotAuth({ url: 'https://a.example/', agent: 'https://stranger.example', privateJwk: key, created: 100, expires: 400 });
    const agents = { 'https://stranger.example': { name: 'Stranger', vendor: 'none' } };
    expect((await verifyWebBotAuth({ method: 'GET', url: 'https://a.example/', headers: signed }, { directories: vectors.directories, now: 200, agents })).ok).toBe(true);
  });
});
