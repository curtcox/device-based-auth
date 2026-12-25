import { expect, it } from 'vitest';
import { acceptedAccounts, grantorNeed } from './grantors.js';

const site = (name, owner, grantable_by) => ({ name, owner, ...(grantable_by ? { grantable_by } : {}) });

it('names the accounts every site accepts, or none in particular', () => {
  expect(acceptedAccounts([])).toBeNull();
  expect(acceptedAccounts([site('a', 'x'), site('b', 'y', 'any')])).toBeNull();
  expect(acceptedAccounts([site('a', 'x'), site('b', 'y', ['x', 'z'])])).toEqual(['y', 'x', 'z']);
  expect(acceptedAccounts([site('a', 'x', 'owner'), site('b', 'y', ['x', 'z'])])).toEqual(['x']);
});

it('says when sites leave no account that could approve', () => {
  const sites = [site('a', 'x', 'owner'), site('b', 'y', 'owner')];
  expect(grantorNeed(sites, 'x')).toEqual({ need: 'grantor', sites: ['b'], accounts: [] });
  expect(grantorNeed([sites[0]], 'x')).toBeNull();
});
