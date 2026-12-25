// What the approval and sign-in pages say of an account that may not be the one meant (^md-show-account).
import { expect, it } from 'vitest';
import { strayWarning } from '../frontend/js/account-card.js';
import { DAY, MINUTE } from './utils/time.js';

it('warns of an account opened today, of an empty one, and of nothing else', () => {
  const now = Date.now();
  const say = (age, balance_microdollars) => strayWarning({ created_at: now - age, balance_microdollars }, now);
  expect(say(5 * MINUTE, 0)).toContain('This account was opened 5 minutes ago and has no balance.');
  expect(say(5 * MINUTE, 10)).toContain('was opened 5 minutes ago. If you already use another one');
  expect(say(40 * DAY, 0)).toContain('This account has no balance.');
  expect(say(DAY, 10)).toBeNull();
  // Not known: nothing is claimed.
  expect(strayWarning({}, now)).toBeNull();
});
