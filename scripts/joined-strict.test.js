import { afterEach, expect, test, vi } from 'vitest';
import { skipCheck } from '../docs/samples/joined-circle.mjs';

afterEach(() => { delete process.env.DBA_JOINED_STRICT; vi.restoreAllMocks(); });

test('a skipped joined check is reported, and fails with --strict (DBA_JOINED_STRICT=1)', () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  skipCheck('device-to-device: skipped');
  expect(log).toHaveBeenCalledWith('device-to-device: skipped');
  process.env.DBA_JOINED_STRICT = '1';
  expect(() => skipCheck('device-to-device: skipped')).toThrow(/--strict: a skipped check fails/);
});
