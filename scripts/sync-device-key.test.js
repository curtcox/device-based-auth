import { describe, it, expect } from 'vitest';
import { staleCopies } from './sync-device-key.mjs';

describe('device-key copies', () => {
  it('every client ships the current packages/device-key/device-key.js (run node scripts/sync-device-key.mjs)', () => {
    expect(staleCopies()).toEqual([]);
  });
});
