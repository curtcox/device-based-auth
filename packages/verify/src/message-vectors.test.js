import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { verifyEvent } from './events.js';
import { verifyLeakedKeys } from './leaked-keys.js';

// spec/vectors: the signed messages devicebasedauth.org sends to sites.
const read = name => JSON.parse(readFileSync(new URL(`../../../spec/vectors/${name}.json`, import.meta.url)));
const { jwks } = read('credentials');
for (const [name, verify] of [['events', verifyEvent], ['leaked-keys', verifyLeakedKeys]]) describe(`${name} vectors`, () => {
  const { issuer, audience, now, cases } = read(name);
  it.each(cases.map(c => [c.name, c]))('%s', async (_, { message, options, expected }) => {
    let result;
    try { await verify(message, { jwks, issuer, audience, now, ...options }); result = { valid: true }; }
    catch (error) { result = { valid: false, code: error.code }; }
    expect(result).toEqual(expected);
  });
});
