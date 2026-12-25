// @vitest-environment jsdom
// Keeping "what is still missing" up to date before a decision, and the steps for confirming it is you.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closePage, openPage, press } from '../../test-utils/page.js';
import { DAY } from '../../src/utils/time.js';

afterEach(closePage);

const shown = selector => document.querySelector(selector);

async function start({ answers, clerk } = {}) {
  const page = openPage({ at: '/approve.html', clerk, answers: { 'GET /api/public/config': clerk ? { audience: 'a', clerk_publishable_key: 'pk' } : { audience: 'a', local: true }, ...answers } });
  const auth = await import('./auth.js');
  await auth.initAuth();
  return { ...page, ...await import('./readiness.js'), box: shown('#main') };
}

describe('watchReadiness', () => {
  const watched = async load => {
    const page = await start();
    const draw = vi.fn(state => state.say); const onReady = vi.fn();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    return { ...page, draw, onReady, watch: page.watchReadiness(page.box, { load, draw, onReady }) };
  };

  it('ignores an answer that a later one overtook', async () => {
    const answers = [];
    const { watch, box, onReady } = await watched(() => new Promise(resolve => { answers.push(resolve); }));
    const first = watch.refresh(); const second = watch.refresh();
    answers[1]({ ready: false, say: 'new' }); await second;
    answers[0]({ ready: true, say: 'old' }); await first;
    expect(box.textContent).toBe('new');
    expect(onReady.mock.calls).toEqual([[false]]);
  });

  it('draws again only what changed, so a half-typed code stays', async () => {
    let state = { ready: false, say: 'a', balance_microdollars: 1 };
    const { watch, draw } = await watched(async () => state);
    await watch.refresh();
    state = { ...state, balance_microdollars: 2 }; await watch.refresh();
    expect(draw).toHaveBeenCalledTimes(1);
    state = { ...state, say: 'b' }; await watch.refresh();
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it('offers the decision when it cannot find out: the server still checks', async () => {
    const { watch, onReady, box } = await watched(async () => { throw new Error('offline'); });
    await watch.refresh();
    expect(onReady.mock.calls).toEqual([[true]]);
    expect(box.textContent).toBe('');
  });

  it('looks again when the window comes back, until stopped', async () => {
    const load = vi.fn(async () => ({ ready: true }));
    const { watch, onReady } = await watched(load);
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(onReady).toHaveBeenCalledOnce());
    watch.stop();
    window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(load).toHaveBeenCalledOnce();
  });

  it('says nothing after it was stopped, even about an answer on its way', async () => {
    let answer;
    const { watch, onReady } = await watched(() => new Promise(resolve => { answer = resolve; }));
    const asked = watch.refresh();
    watch.stop(); answer({ ready: true }); await asked;
    expect(onReady).not.toHaveBeenCalled();
  });
});

describe('the step that confirms it is you', () => {
  const step = async (confirmation, options, page) => {
    const { confirmationStep, box, ...rest } = await start(page);
    const refresh = vi.fn(async () => {}); const beforeLeaving = vi.fn();
    box.replaceChildren(confirmationStep(confirmation, { refresh, beforeLeaving, ...options }));
    return { ...rest, box, refresh, beforeLeaving };
  };
  const NOTHING = { 'GET /api/v1/account': { account: 'ann' }, 'GET /api/v1/account/recovery': { recovery_codes_left: 0 } };

  it('keeps what was typed before signing in again', async () => {
    const clerk = { user: { id: 'u' }, signOut: vi.fn(async () => {}) };
    const { address, beforeLeaving } = await step({ status: 'sign_in_again', max_age_minutes: 10 }, {}, { clerk });
    press('#sign-in-again');
    await vi.waitFor(() => expect(address.reload).toHaveBeenCalled());
    expect(beforeLeaving).toHaveBeenCalledOnce();
    expect(clerk.signOut).toHaveBeenCalled();
  });

  it('only looks again when there is no such sign-in to repeat', async () => {
    const { address, refresh } = await step({ status: 'sign_in_again', max_age_minutes: 10 });
    press('#sign-in-again');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(address.reload).not.toHaveBeenCalled();
    expect(shown('#sign-in-again').disabled).toBe(false);
  });

  it('asks a gate only when pressed', async () => {
    const { server, refresh } = await step({ status: 'ask_gate', gates: [{ label: 'Key', kind: 'webauthn' }] }, {}, {
      answers: { 'GET /api/v1/session/confirmation': { gates: [{}] }, 'POST /api/v1/session/reverify': { status: 'reverified' } }
    });
    expect(server.sent('POST /api/v1/session/reverify')).toEqual([]);
    expect(shown('#confirm-step').textContent).toContain('Asks “Key” (passkey or security key)');
    press('#confirm-now');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  });

  it('offers a private window only for a request that can be finished there', async () => {
    const stuck = { status: 'other_browser', gates: [], ways: { google_or_github: true, recovery_codes_left: 0 } };
    await step(stuck, { link: true }, { answers: NOTHING });
    expect(shown('#finish-elsewhere')).toBeTruthy();
    await step(stuck, {}, { answers: NOTHING });
    expect(shown('#finish-elsewhere')).toBeNull();
    await step({ ...stuck, ways: { google_or_github: false, recovery_codes_left: 0 } }, { link: true }, { answers: NOTHING });
    expect(shown('#finish-elsewhere')).toBeNull();
  });

  it('warns when the request ends before a first passkey starts', async () => {
    const waiting = { status: 'waiting', gates: [], first_passkey: { active_at: Date.now() + 2 * DAY } };
    const inDays = days => Math.floor((Date.now() + days * DAY) / 1000);
    await step(waiting, { expiresAt: inDays(1) }, { answers: NOTHING });
    expect(shown('#request-ends-first')).toBeTruthy();
    await step(waiting, { expiresAt: inDays(3) }, { answers: NOTHING });
    expect(shown('#request-ends-first')).toBeNull();
  });
});
