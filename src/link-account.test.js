import { expect, it } from 'vitest';
import { splitAccount } from '../frontend/js/link-account.js';
import { splitPrefill } from '../frontend/js/dashboard-prefill.js';
import { dashboardLink } from './utils/dashboard-link.js';

const hashOf = url => new URL(url).hash.slice(1);
const env = { APP_ORIGIN: 'https://devicebasedauth.org' };

it('reads back the account the server names, and the page as it was', () => {
  expect(splitAccount(hashOf(dashboardLink(env, '#approvals', 'acct_A-1')))).toEqual({ route: 'approvals', account: 'acct_A-1' });
  expect(splitAccount(hashOf(dashboardLink(env, '#credential/crd_1', 'user_1')))).toEqual({ route: 'credential/crd_1', account: 'user_1' });
  expect(splitAccount(hashOf(dashboardLink(env, undefined, 'user_1')))).toEqual({ route: 'credentials', account: 'user_1' });
  expect(dashboardLink(env, '#gates')).toBe('https://devicebasedauth.org/app.html#gates');
});

it('leaves a docs prefill alone, also one that mentions an account', () => {
  const prefill = `&prefill=${encodeURIComponent(JSON.stringify({ form: 'gate-totp-form', fields: { label: '&account=x' } }))}`;
  expect(splitAccount(`gates${prefill}`)).toEqual({ route: `gates${prefill}`, account: null });
  const both = splitAccount(`gates&account=user_1${prefill}`);
  expect(both.account).toBe('user_1');
  expect(splitPrefill(both.route)).toMatchObject({ route: 'gates', prefill: { fields: { label: '&account=x' } } });
});

it('drops what is not an account id', () => {
  for (const bad of ['', 'a b', '%', '<img>', 'x'.repeat(129)]) expect(splitAccount(`gates&account=${bad}`)).toEqual({ route: 'gates', account: null });
});
