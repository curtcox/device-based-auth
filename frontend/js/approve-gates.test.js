// @vitest-environment jsdom
// What the sites require, on the approval page: which gates it offers, and what it writes in the grants.
import { afterEach, expect, it, vi } from 'vitest';
import { closePage, openPage, shown, type } from '../../test-utils/page.js';

afterEach(closePage);

const DELETE = 'example:records:delete';
const KEY = { id: 'gate_key', kind: 'webauthn', label: 'Key' };
const CIRCLE = { id: 'gate_circle', kind: 'circle', label: 'Family', n: 3, min_people: 2, min_wait_s: 300, owner_votes: false, state: 'active' };
const BOTH = [{ kinds: ['webauthn'] }, { kinds: ['circle'], approvals: 3, people: 2, others_only: true }];

async function start({ gates = { items: [KEY, CIRCLE] }, policy = { require: true, kinds: [], all: BOTH }, grant = {} } = {}) {
  openPage({ at: '/approve.html', answers: { 'GET /api/v1/gates': gates } });
  const { siteGates } = await import('./approve-gates.js');
  const change = vi.fn(grants => section.show(grants));
  const section = siteGates([{ name: 'example.org', actions: [{ action: DELETE, gates: policy }, { action: 'example:records:read' }] }], change);
  shown('#main').replaceChildren(section.element);
  section.show([{ actions: ['example:records:read'] }, { actions: [DELETE], ...grant }]);
  await vi.waitFor(() => expect(section.element.childElementCount).toBeGreaterThan(0));
  const text = () => section.element.textContent;
  return { change, section, text, add: () => section.element.querySelector('button').click(), added: () => change.mock.calls[0][0][1].require };
}

it('names each requirement and writes a separate entry for each, from gates that meet it', async () => {
  const weak = { ...CIRCLE, id: 'gate_weak', label: 'Loose', n: 2 }; const unready = { ...CIRCLE, id: 'gate_new', label: 'New', state: 'pending' };
  const { add, added, text, section } = await start({ gates: { items: [weak, KEY, unready, CIRCLE] } });
  expect(text()).toContain(`${DELETE} needs a separate approval for each of these:`);
  expect(text()).toContain('2. a gate of kind circle, that needs at least 3 approvals, 2 or more of them from people, not counting the account owner’s own vote');
  expect([...section.element.querySelectorAll('option')].map(o => o.textContent)).toEqual(['Key (webauthn)', 'Family (circle)']);
  add();
  expect(added()).toEqual({ gates: [{ any: ['gate_key'] }, { any: ['gate_circle'] }] });
  expect(text()).toContain('The grants name gates for it.');
});

it('keeps the gates a grant already names, and adds only what is missing', async () => {
  const { add, added } = await start({ grant: { require: { online: true, gates: [{ any: ['gate_circle'], timeout_s: 900 }] } } });
  add();
  expect(added()).toEqual({ online: true, gates: [{ any: ['gate_circle'], timeout_s: 900, on_timeout: 'deny' }, { any: ['gate_key'] }] });
});

it('writes step-up as the gate entry it stands for, since a grant cannot have both', async () => {
  const { add, added } = await start({ policy: { require: true, kinds: ['webauthn'] }, grant: { require: { step_up: true } } });
  add();
  expect(added()).toEqual({ gates: [{ any: ['owner'], timeout_s: 600, on_timeout: 'deny' }, { any: ['gate_key'] }] });
});

it('asks for different gates where one was chosen twice', async () => {
  const other = { ...KEY, id: 'gate_spare', label: 'Spare' };
  const { add, change, text, section, added } = await start({ gates: { items: [KEY, other] }, policy: { require: true, kinds: [], all: [{ kinds: ['webauthn'] }, { kinds: ['webauthn'] }] } });
  add();
  expect(change).not.toHaveBeenCalled(); expect(text()).toContain('Each requirement needs a gate of its own.');
  section.element.querySelectorAll('select')[1].id = 'second'; type('#second', 'gate_spare');
  add();
  expect(added().gates).toEqual([{ any: ['gate_key'] }, { any: ['gate_spare'] }]);
});

it('says where to get a gate the owner does not have', async () => {
  const { text, section } = await start({ gates: { items: [KEY] } });
  expect(text()).toContain('You have no such gate.');
  expect(section.element.querySelector('button')).toBeNull();
});

it('says so when the gates cannot be read, and nothing where no action requires any', async () => {
  const { text, section } = await start({ gates: Promise.reject(new Error('offline')) });
  expect(text()).toContain('could not be loaded');
  const { siteGates } = await import('./approve-gates.js');
  const none = siteGates([{ actions: [{ action: DELETE }] }], () => {}); none.show([{ actions: [DELETE] }]);
  expect(none.element.childElementCount).toBe(0); expect(section).toBeTruthy();
});
