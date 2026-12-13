import { expect, it } from 'vitest';
import { approvalWindow, DEFAULT_APPROVAL_WAIT_SECONDS } from './approval-wait.js';

it('defaults to 15 minutes and accepts an explicit preference up to 96 hours', () => {
  expect(DEFAULT_APPROVAL_WAIT_SECONDS).toBe(900);
  expect(approvalWindow(600)).toBe(600);
  expect(approvalWindow(345600)).toBe(345600);
  for (const value of [0, -1, 1.5, 345601, NaN]) expect(() => approvalWindow(value)).toThrow(/96 hours/);
});
