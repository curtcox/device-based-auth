import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { signStandardWebhook, verifyStandardWebhook, newWebhookSecret } from './standard-webhooks.js';

const vectors = JSON.parse(readFileSync(new URL('../../../spec/vectors/standard-webhooks.json', import.meta.url)));

describe('Standard Webhooks vectors', () => {
  for (const v of vectors.sign) it(`signs: ${v.note || v.id}`, async () => {
    expect((await signStandardWebhook(v))['webhook-signature']).toBe(v.signature);
  });
  for (const v of vectors.verify) it(`verifies: ${v.name}`, async () => {
    const result = await verifyStandardWebhook(v.headers, v.body, v.secrets, { now: v.now, tolerance: vectors.tolerance_s });
    expect(v.expected.ok ? { ok: result.ok } : { ok: result.ok, reason: result.reason }).toEqual(v.expected);
  });
});

describe('Standard Webhooks', () => {
  it('round-trips with a new secret and reads Headers objects', async () => {
    const secret = newWebhookSecret();
    const signed = await signStandardWebhook({ secret, id: 'evt_1', timestamp: 100, body: '{}' });
    expect((await verifyStandardWebhook(new Headers(signed), '{}', secret, { now: 100 })).ok).toBe(true);
  });
  it('refuses malformed secrets and ids', async () => {
    await expect(signStandardWebhook({ secret: 'nope', id: 'a', timestamp: 1, body: '' })).rejects.toThrow(/whsec_/);
    await expect(signStandardWebhook({ secret: newWebhookSecret(), id: 'a.b', timestamp: 1, body: '' })).rejects.toThrow(/id/);
  });
});
