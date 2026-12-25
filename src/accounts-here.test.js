import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { accountHere, accountsHere, forgetAccount, forgetSite, lastAt, likelyAccount, rememberAccount, remembersAccounts, setRemembering, waysIn } from '../frontend/js/accounts-here.js';

let stored;
beforeEach(() => {
  stored = new Map();
  vi.stubGlobal('localStorage', { getItem: k => stored.get(k) ?? null, setItem: (k, v) => { stored.set(k, v); }, removeItem: k => { stored.delete(k); } });
});
afterEach(() => vi.unstubAllGlobals());

it('expects the account a site suggests if it was used here, then the last one there, then the last one', () => {
  expect(likelyAccount()).toBeNull();
  rememberAccount('user_a', { provider: 'GitHub, @a', site: 'one.example' }, 1);
  rememberAccount('user_b', { site: 'two.example' }, 2);
  expect(accountsHere().map(a => a.account)).toEqual(['user_b', 'user_a']);
  expect(likelyAccount().account).toBe('user_b');
  expect(likelyAccount({ site: 'one.example' }).account).toBe('user_a');
  expect(likelyAccount({ site: 'new.example' }).account).toBe('user_b');
  expect(likelyAccount({ site: 'two.example', hint: 'user_a' }).account).toBe('user_a');
  expect(likelyAccount({ site: 'two.example', except: 'user_b' }).account).toBe('user_a');
  expect(likelyAccount({ site: 'two.example', among: ['user_a', 'user_z'] }).account).toBe('user_a');
  expect(likelyAccount({ among: ['user_z'] })).toBeNull();
  // A hint for an account never used here says nothing.
  expect(likelyAccount({ site: 'two.example', hint: 'stranger' }).account).toBe('user_b');
});

it('keeps every way an account signed in here, and says them', () => {
  rememberAccount('user_a', { provider: 'GitHub, @a' }, 1);
  rememberAccount('user_a', { device: true }, 2);
  expect(accountsHere()).toEqual([{ account: 'user_a', used: 2, provider: 'GitHub, @a', device: true, sites: {} }]);
  expect(waysIn(accountHere('user_a'))).toBe('GitHub, @a; this browser was one of its devices');
  expect(waysIn({ provider: '', device: false })).toBe('');
});

it('forgets an account, a site that refused it, or everything, and then remembers nothing', () => {
  rememberAccount('user_a', { site: 'one.example' }, 1);
  rememberAccount('user_b', {}, 2);
  forgetSite('user_a', 'one.example');
  expect(lastAt('one.example')).toBeNull();
  forgetAccount('user_b');
  expect(accountsHere().map(a => a.account)).toEqual(['user_a']);
  setRemembering(false);
  rememberAccount('user_a', {}, 3);
  expect([accountsHere(), remembersAccounts()]).toEqual([[], false]);
  setRemembering(true);
  rememberAccount('user_a', {}, 4);
  expect(accountsHere()).toHaveLength(1);
});

it('is bounded, and survives a store that holds something else or refuses', () => {
  for (let i = 0; i < 15; i++) rememberAccount(`user_${i}`, { site: 's.example' }, i);
  expect(accountsHere()).toHaveLength(10);
  for (let i = 0; i < 30; i++) rememberAccount('user_14', { site: `s${i}.example` }, 100 + i);
  expect(Object.keys(accountHere('user_14').sites)).toHaveLength(20);
  for (const junk of ['{', '{}', 'null', '[null, 7, {"account":"<b>","used":1}, {"account":"a"}]']) { stored.set('dba-accounts-here', junk); expect(accountsHere()).toEqual([]); }
  vi.stubGlobal('localStorage', { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } });
  rememberAccount('user_a');
  expect([accountsHere(), remembersAccounts()]).toEqual([[], false]);
});
