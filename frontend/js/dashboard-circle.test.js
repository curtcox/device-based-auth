// @vitest-environment jsdom
// The My circle page with several circles (^mp-circles), against the real Worker: one circle is shown at once, several are listed and each opens by itself.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { appears, closePage, named, openPage, press, shown, type, until } from '../../test-utils/page.js';
import { call, setFunds, settle, testEnv } from '../../test-utils/env.js';
import { circleHelpers } from '../../test-utils/circles.js';

let env;
const { create, invite, join, ready, circle, propose } = circleHelpers(() => env);
beforeEach(async () => {
  env = await testEnv();
  for (const who of ['alice', 'bob', 'carol', 'dave']) await setFunds(env, who, 5_000_000);
});
afterEach(closePage);

async function open(at = '#circle', who = 'alice') {
  localStorage.setItem('dba-local-user', who);
  const page = openPage({ at: `/app.html${at}`, worker: async (method, path, sent) => { const { status, body } = await call(env, method, path, sent); return Response.json(body, { status }); } });
  await import('./app.js');
  return page;
}
/** Follow the link, as the browser would. */
const follow = (page, hash) => { page.address.hash = hash; window.dispatchEvent(new Event('hashchange')); };

it('shows an only circle at once, and opens another one when it is created', async () => {
  await create();
  const page = await open();
  await appears('#owned-circle');
  expect(shown('#owned-circle h2').textContent).toBe('My chosen people');
  const form = shown('#circle-create');
  expect(form.closest('details').open).toBe(false);
  form.closest('details').open = true;
  type('#circle-create [name="label"]', 'Recovery'); type('#circle-create [name="n"]', '1');
  press('#circle-create button');
  await until(() => expect(page.address.hash).toMatch(/^#circle\/gate_/));
  follow(page, page.address.hash);
  await until(() => expect(shown('#owned-circle h2').textContent).toBe('Recovery'));
});

it('lists several with their rule and state', async () => {
  const first = await ready(); await create({ label: 'Recovery', n: 1 });
  await propose(first, { n: 1 }); await settle(env);
  await open();
  await appears('#owned-circles');
  expect([...document.querySelectorAll('#owned-circles a')].map(a => a.textContent)).toEqual(['My chosen people', 'Recovery']);
  const [mine, recovery] = [...document.querySelectorAll('#owned-circles .card')].map(card => card.textContent);
  expect(mine).toContain('2 approvals are needed. One refusal stops a request. Minimum wait: 1 minute.'); expect(mine).toContain('Protection is on. 2 people have joined. A change is announced.');
  expect(recovery).toContain('Not on yet. 0 people have joined.');
  expect(document.querySelector('#owned-circle')).toBeNull();
});

it('opens the circle its address names, and goes back to the list when a draft is discarded', async () => {
  await ready(); const { id } = (await create({ label: 'Draft' })).body;
  const page = await open(`#circle/${id}`);
  await appears('#owned-circle');
  expect(shown('#owned-circle h2').textContent).toBe('Draft');
  expect(named('All my circles').getAttribute('href')).toBe('#circle');
  press(named('Discard draft circle'));
  press(named('Yes, discard draft circle'));
  await until(() => expect(page.address.hash).toBe('#circle'));
  follow(page, '#circle');
  await until(() => expect(shown('#owned-circle h2').textContent).toBe('My chosen people'));
});

it('says so when the circle its address names was removed', async () => {
  const id = await ready();
  await propose(id, { delete: true }); await settle(env);
  const change = await env.ACCOUNTS.get('alice').storage.list({ prefix: 'circle-change:' });
  for (const [key, row] of change) await env.ACCOUNTS.get('alice').storage.put(key, { ...row, effective_at: Date.now() });
  await open(`#circle/${id}`);
  await appears('#circle-removed');
  expect(shown('#circle-removed').textContent).toContain('“My chosen people” was removed.');
  expect(document.querySelector('#circle-policy')).toBeNull();
});

it('counts votes instead of vetoes where the owner chooses so, and asks each helper with that rule', async () => {
  const id = await ready();
  await open(`#circle/${id}`);
  await appears('#circle-policy');
  type('#circle-policy [name="on_deny"]', 'vote');
  press('#circle-policy button');
  await until(() => expect(shown('#circle-review').textContent).toContain('Votes are counted: a refusal is one vote against.'));
  press(named('Announce this change'));
  await appears('#circle-pending');
  const [change] = (await env.ACCOUNTS.get('alice').storage.list({ prefix: 'circle-change:' })).values();
  expect(change).toMatchObject({ weakening: true, change: { on_deny: 'vote', n: 2, min_wait_s: 60 } });
});

it('says what counting your own vote means before announcing it', async () => {
  const id = await ready(['bob', 'carol'], { n: 2 });
  await open(`#circle/${id}`);
  await appears('#circle-policy');
  shown('#circle-policy [name="owner_votes"]').click();
  press(named('Review protection change'));
  await until(() => expect(shown('#circle-review').textContent).toContain('2 approvals are needed. The protected person’s own vote counts.'));
  expect(shown('#circle-review').textContent).toContain('The others can also reach 2 without you.');
});

it('shows who is a person and who an agent, and lets a helper from before say which', async () => {
  const { id } = (await create()).body;
  await join(id, 'bob'); await join(id, 'carol', 'agent');
  await open(`#circle/${id}`);
  await appears('[data-member="bob"]');
  expect(shown('[data-member="carol"]').textContent).toContain('Counts as a software agent.');
  expect(shown('[data-member="bob"]').textContent).toContain('Does not count as a person: neither of you has said it is one.');
  press(named('Say it is a person'));
  await until(() => expect(shown('[data-member="bob"]').textContent).toContain('It counts as one once they say so too'));
});

it('joins as what the invitation says', async () => {
  const { id } = (await create()).body;
  const { token } = await invite(id, 'dave', 'agent');
  await open(`#circle-join/${encodeURIComponent(token)}`, 'dave');
  await appears('#join-as');
  expect(shown('#join-as').textContent).toContain('You join as a software agent');
  press(named('Join this circle'));
  await until(async () => expect((await circle(id)).members).toMatchObject([{ account: 'dave', as: 'agent' }]));
});
