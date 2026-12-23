import { describe, expect, it } from 'vitest';
import { API_ROUTES } from '../../src/index.js';
import { Reporter } from './vendor/subetha-reports/reports.js';
import { broke, createRecorder, errorOnly, recordingFetch, routeOnly } from './problem-recorder.js';

const recorderWith = (options = {}) => createRecorder({ Reporter, app: 'test', ...options });
const text = recorder => recorder.reporter.build().text;

describe('routeOnly', () => {
  // A new route whose parameter follows a word IDS_AFTER does not know fails here: add the word.
  it('keeps every route the Worker has and none of its parameters', () => {
    for (const { path } of API_ROUTES) {
      const asked = path.replace(/[:*][A-Za-z_]+/g, 'planted-word');
      expect(routeOnly(asked), path).toBe(path.replace(/[:*][A-Za-z_]+/g, '*'));
    }
  });
  it('leaves out what follows ? and #, and everything a proxied vendor path holds', () => {
    expect(routeOnly('/api/v1/audiences/example.com?name=planted#planted')).toBe('/api/v1/audiences/*');
    expect(routeOnly('/api/v1/github/proxy/repos/planted/planted')).toBe('/api/v1/github/proxy/*/*/*');
  });
});

describe('errorOnly', () => {
  it('drops messages that may repeat what was typed, and keeps the code and status', () => {
    expect(errorOnly(Object.assign(new Error('planted'), { code: 'invalid_request', status: 400 }))).toMatchObject({ name: 'Error', message: 'HTTP 400 invalid_request' });
    expect(errorOnly(new SyntaxError('"planted" is not valid JSON')).message).toBe('[message left out]');
    expect(errorOnly('planted')).toMatchObject({ name: 'Error', message: '[message left out]', stack: '' });
  });
  it('keeps where the program broke, and not a message its stack repeats', () => {
    const { message, stack } = errorOnly(new TypeError('Cannot read properties of null (reading "planted")\n    at planted (/x/planted.js:1:1)'));
    expect(message).not.toMatch(/reading "planted"/);
    expect(stack).toMatch(/^at .*\(problem-recorder\.test\.js:\d+:\d+\)/);
    expect(stack).not.toContain('planted');
  });
});

describe('a recorder', () => {
  const SECRETS = {
    credential: 'eyJhbGciOiJFUzI1NiJ9.eyJqdGkiOiJjcmRfMSJ9.c2lnbmF0dXJl', 'enrollment id': 'enr_7KQ2M4XWZP', 'enrollment token': 'dbae_9fK2mQ7xLpR4', 'API key': 'dbak_9fK2mQ7xLpR4',
    'email link': 'emv_9fK2mQ7xLpR4', 'recovery link': 'erl_9fK2mQ7xLpR4', invitation: 'inv_9fK2mQ7xLpR4', 'account id': 'acct_7KQ2M4XWZP', 'recovery code': '7KQ2-M4XW-ZP9D',
    'recovery code in lowercase': '7kq2-m4xw-zp9d', 'pairing code': 'M4XW-7KQ2', 'passkey signature': 'MEUCIQDx7Yb2Kc9LrVnQ4sTw8Zp1', 'exact value': 'plain words of a secret'
  };
  it('removes every kind of secret, even from what the person writes', () => {
    const recorder = recorderWith({ secrets: () => [SECRETS['exact value']] });
    for (const secret of Object.values(SECRETS)) recorder.step(`tried ${secret}`, { button: secret });
    const report = recorder.reporter.build(Object.values(SECRETS).map(secret => `I used ${secret}.`).join('\n')).text;
    for (const [kind, secret] of Object.entries(SECRETS)) expect(report, kind).not.toContain(secret);
  });
  it('keeps the words that say what happened', () => {
    const recorder = recorderWith();
    recorder.step('pressed', { button: 'pair-code', form: 'recover-gate' });
    recorder.request({ method: 'POST', url: '/api/v1/settings/recovery-codes', status: 403, code: 'invalid_recovery_code', requestId: '9a1b2c3d4e5f6789-ORD' });
    const [{ detail }] = recorder.reporter.build().report.steps;
    expect(detail).toEqual({ button: 'pair-code', form: 'recover-gate' });
    expect(recorder.reporter.build().report.requests[0]).toMatchObject({ path: '/api/v1/settings/recovery-codes', code: 'invalid_recovery_code', request_id: '9a1b2c3d4e5f6789-ORD' });
  });
  it('keeps an error once, and is off without a topic and a key', () => {
    const recorder = recorderWith();
    const error = new Error('x');
    expect([recorder.error(error), recorder.error(error)]).toEqual([true, false]);
    expect(recorder.reporter.build().report.errors).toHaveLength(1);
    for (const settings of [undefined, null, {}, { topic: '@a/b' }, { key: {} }]) expect(recorder.configure(settings)).toBe(false);
  });
});

describe('recordingFetch', () => {
  const origin = 'https://dba.example';
  it('keeps how this server\'s requests ended, without headers, bodies or queries', async () => {
    const recorder = recorderWith();
    const ended = [];
    const response = () => new Response(JSON.stringify({ error: 'planted answer', code: 'invalid_enrollment' }), { status: 400, headers: { 'cf-ray': '9a1b2c3d4e5f6789-ORD' } });
    const fetch = recordingFetch({ recorder, origin, fetch: async () => response(), onEnd: end => ended.push(end.status) });
    const answer = await fetch(`${origin}/api/v1/enrollments/approve?planted=planted`, { method: 'POST', body: 'planted body', headers: { authorization: 'planted header' } });
    expect((await answer.json()).error).toBe('planted answer');
    await fetch('https://other.example/planted');
    expect(ended).toEqual([400]);
    expect(recorder.reporter.build().report.requests).toEqual([expect.objectContaining({ method: 'POST', path: '/api/v1/enrollments/approve', status: 400, code: 'invalid_enrollment', request_id: '9a1b2c3d4e5f6789-ORD' })]);
    expect(text(recorder)).not.toContain('planted');
  });
  it('passes a failure on, and does not count one the caller asked for', async () => {
    const recorder = recorderWith();
    const ended = [];
    const failing = error => recordingFetch({ recorder, origin, fetch: async () => { throw error; }, onEnd: end => ended.push(end.status) })(`${origin}/health`);
    await expect(failing(new TypeError('Failed to fetch'))).rejects.toThrow('Failed to fetch');
    await expect(failing(new DOMException('stopped', 'AbortError'))).rejects.toThrow('stopped');
    expect(ended).toEqual([0]);
  });
});

it('offers a report for what broke, and in a ceremony for a refusal nobody gave', () => {
  const refused = (code, status = 400) => Object.assign(new Error('x'), { code, status });
  for (const ceremony of [true, false]) {
    expect(broke(new TypeError('x'), ceremony)).toBe(true);
    expect(broke(refused('internal', 500), ceremony)).toBe(true);
    for (const code of ['denied', 'expired', 'recovery_denied', 'invalid_recovery_code', 'reverification_required', 'insufficient_balance']) expect(broke(refused(code), ceremony), code).toBe(false);
    expect(broke(new Error('Use 1–128 letters'), ceremony)).toBe(false);
  }
  expect([broke(refused('invalid_enrollment'), true), broke(refused('invalid_enrollment'), false)]).toEqual([true, false]);
});
