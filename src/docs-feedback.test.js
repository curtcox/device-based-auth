import { describe, it, expect } from 'vitest';
import { testEnv, call } from '../test-utils/env.js';
import { cleanReport } from './api/docs-feedback.js';
import { addFeedback, listFeedback, FEEDBACK_PER_CALLER_DAY, FEEDBACK_KEEP_MS } from './durable-objects/safety-feedback.js';
import { MemoryStorage } from '../test-utils/storage.js';

const report = { example: 'dba:example/whoami', step: 1, error_code: 'insufficient_balance', kit: '1.0.0', note: 'stopped here' };
const from = ip => ({ 'CF-Connecting-IP': ip });

describe('docs problem reports (B18 DX4, interactive_docs §5.7)', () => {
  it('keeps exactly the five members and refuses anything else', () => {
    expect(cleanReport(JSON.stringify(report))).toEqual(report);
    expect(cleanReport('{"example":"x:example/feed"}')).toEqual({ example: 'x:example/feed', step: null, error_code: null, kit: null, note: '' });
    for (const bad of [{ ...report, email: 'a@b' }, { ...report, example: 'whoami' }, { ...report, note: 'x'.repeat(501) }, { ...report, step: -1 }, { ...report, error_code: 'Bad Code' }]) {
      expect(() => cleanReport(JSON.stringify(bad))).toThrow();
    }
  });

  it('is free and public, capped per address per day, and readable only by the operator', async () => {
    const env = await testEnv({ OPERATOR_ACCOUNT: 'operator-1' });
    for (let i = 0; i < FEEDBACK_PER_CALLER_DAY; i++) {
      const sent = await call(env, 'POST', '/api/v1/docs/feedback', { body: report, headers: from('192.0.2.1') });
      expect(sent.status).toBe(200);
      expect(sent.body.cost_microdollars).toBe(0);
    }
    expect((await call(env, 'POST', '/api/v1/docs/feedback', { body: report, headers: from('192.0.2.1') })).body.code).toBe('rate_limited');
    expect((await call(env, 'POST', '/api/v1/docs/feedback', { body: report, headers: from('192.0.2.2') })).status).toBe(200);
    expect((await call(env, 'GET', '/api/v1/docs/feedback', { auth: 'alice' })).status).toBe(403);
    expect((await call(env, 'GET', '/api/v1/docs/feedback')).status).toBe(401);
    const list = await call(env, 'GET', '/api/v1/docs/feedback', { auth: 'operator-1' });
    expect(list.body.items).toHaveLength(FEEDBACK_PER_CALLER_DAY + 1);
    expect(list.body.items[0]).toMatchObject(report);
    expect(JSON.stringify(list.body)).not.toContain('192.0.2');
  });

  it('forgets yesterday\'s counts and drops reports after 90 days', async () => {
    const storage = new MemoryStorage();
    const day = 86400000; const start = Date.UTC(2026, 0, 1);
    await addFeedback(storage, { report, caller: 'h1', day: '2026-01-01' }, start);
    expect([...storage.rows.keys()].some(key => key.startsWith('fbc:2026-01-01'))).toBe(true);
    await addFeedback(storage, { report, caller: 'h2', day: '2026-01-02' }, start + day);
    expect([...storage.rows.keys()].some(key => key.startsWith('fbc:2026-01-01') || key.startsWith('fbd:2026-01-01'))).toBe(false);
    expect((await listFeedback(storage, {}, start + day)).items).toHaveLength(2);
    const later = start + FEEDBACK_KEEP_MS + 2 * day;
    await addFeedback(storage, { report, caller: 'h3', day: '2026-04-03' }, later);
    expect((await listFeedback(storage, {}, later)).items).toHaveLength(1);
  });

  it('pages newest first with a cursor', async () => {
    const storage = new MemoryStorage();
    for (let i = 0; i < 105; i++) await addFeedback(storage, { report: { ...report, step: i }, caller: `c${i}`, day: '2026-01-01' }, Date.UTC(2026, 0, 1) + i);
    const now = Date.UTC(2026, 0, 2);
    const first = await listFeedback(storage, {}, now);
    expect(first.items).toHaveLength(100);
    expect(first.items[0].step).toBe(104);
    const second = await listFeedback(storage, { cursor: first.next_cursor }, now);
    expect(second.items.map(item => item.step)).toEqual([4, 3, 2, 1, 0]);
    expect(second.next_cursor).toBeNull();
  });
});
