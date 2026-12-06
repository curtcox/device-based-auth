import { describe, it, expect } from 'vitest';
import { classifyRefresh, rotatedSlot, REFRESH_REUSE_GRACE_MS } from './refresh-rotation.js';

describe('refresh rotation with a reuse grace window', () => {
  const now = 1_000_000;
  it('accepts the current token, falling back to the record before any refresh', () => {
    expect(classifyRefresh({ hash: 'b', at: now }, { hash: 'b', new_hash: 'c', now })).toBe('current');
    expect(classifyRefresh(undefined, { hash: 'a', new_hash: 'b', current: 'a', now })).toBe('current');
  });

  it('replays the predecessor inside the window only while its successor is current', () => {
    const slot = rotatedSlot('a', 'b', now);
    expect(slot).toEqual({ hash: 'b', at: now, prev: 'a' });
    expect(classifyRefresh(slot, { hash: 'a', new_hash: 'b', now: now + REFRESH_REUSE_GRACE_MS })).toBe('replay');
    expect(classifyRefresh(slot, { hash: 'a', new_hash: 'b', now: now + REFRESH_REUSE_GRACE_MS + 1 })).toBe('reused');
    // A predecessor whose derived successor isn't the current token was rotated past: reuse.
    expect(classifyRefresh(slot, { hash: 'a', new_hash: 'x', now })).toBe('reused');
    expect(classifyRefresh(rotatedSlot('b', 'c', now), { hash: 'a', new_hash: 'b', now })).toBe('reused');
  });

  it('a stable token keeps no predecessor', () => {
    expect(rotatedSlot('s', 's', now)).toEqual({ hash: 's', at: now });
  });
});
