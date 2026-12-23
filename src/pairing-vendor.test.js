import { it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

it('the QR reader is the reviewed copy, byte for byte (frontend/js/pair-scan.js)', () => {
  const file = readFileSync(new URL('../frontend/vendor/jsqr/jsQR-fk.js', import.meta.url));
  expect(createHash('sha256').update(file).digest('hex')).toBe('551bae92930708f031a8531e80e30f22c56e9dea27c33f4c2c146cde8e4cc40b');
});
