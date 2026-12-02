import { describe, it, expect } from 'vitest';
import { UsageError } from './errors.js';
import { monthBounds, openaiOrigin, cleanProjectId, fetchOpenaiUsage, summarizeDbaOpenaiLinks, formatOpenaiUsageReport } from './openai-usage.js';

describe('dba openai usage (VX10/OA9 §12.2)', () => {
  it('computes UTC month bounds and validates origin and project id', () => {
    const now = new Date('2026-12-15T12:00:00Z');
    expect(monthBounds('2026-11', now)).toEqual({
      month: '2026-11',
      startTime: Date.UTC(2026, 10, 1) / 1000,
      endTime: Date.UTC(2026, 11, 1) / 1000
    });
    expect(monthBounds(undefined, now)).toEqual({
      month: '2026-12',
      startTime: Date.UTC(2026, 11, 1) / 1000,
      endTime: Math.floor(now.getTime() / 1000)
    });
    expect(() => monthBounds('2026-13', now)).toThrow(UsageError);
    expect(openaiOrigin('https://api.openai.com/v1')).toBe('https://api.openai.com');
    expect(openaiOrigin('http://127.0.0.1:9999')).toBe('http://127.0.0.1:9999');
    expect(() => openaiOrigin('http://api.openai.com')).toThrow(UsageError);
    expect(cleanProjectId('proj_abc123')).toBe('proj_abc123');
    expect(() => cleanProjectId('not-a-project')).toThrow(UsageError);
  });

  it('paginates OpenAI costs and completions usage using OPENAI_ADMIN_KEY strictly against OpenAI', async () => {
    const calls = [];
    const fetcher = async (url, init) => {
      calls.push({ url, auth: init.headers.Authorization });
      const u = new URL(url);
      if (u.pathname === '/v1/organization/costs') {
        if (!u.searchParams.get('page')) {
          return Response.json({
            data: [{ results: [{ amount: { value: 1.25, currency: 'usd' } }] }],
            has_more: true, next_page: 'p2'
          });
        }
        return Response.json({
          data: [{ results: [{ amount: { value: 0.75, currency: 'usd' } }] }],
          has_more: false
        });
      }
      return Response.json({
        data: [{ results: [{ input_tokens: 1000, output_tokens: 250, input_cached_tokens: 300, num_model_requests: 5 }] }],
        has_more: false
      });
    };

    const result = await fetchOpenaiUsage({
      adminKey: 'sk-admin-secret-local',
      month: '2026-12',
      projectId: 'proj_test1',
      now: new Date('2026-12-02T12:00:00Z'),
      fetch: fetcher
    });

    expect(calls.every(c => c.url.startsWith('https://api.openai.com/v1/organization/') && c.auth === 'Bearer sk-admin-secret-local')).toBe(true);
    expect(calls[0].url).toContain('project_ids=proj_test1');
    expect(result.costs).toEqual({ total_usd: 2, currency: 'usd', buckets: 2, truncated: false });
    expect(result.completions).toEqual({ input_tokens: 1000, output_tokens: 250, cached_input_tokens: 300, requests: 5, buckets: 1, truncated: false });
    await expect(fetchOpenaiUsage({ adminKey: '' })).rejects.toThrow(UsageError);
  });

  it('summarizes DBA OpenAI links for the matching UTC month and formats the report', () => {
    const dba = summarizeDbaOpenaiLinks([
      { id: 'lnk_AAAAAAAAAAAAAAAA', provider: 'openai', name: 'Prod OpenAI', status: 'live', monthly_cap_microdollars: 100000, spend_month: { month: '2026-12', fee_microdollars: 60, broker_fee_microdollars: 40, broker_calls: 2, link_token_microdollars: 20, link_token_calls: 1 } },
      { id: 'lnk_BBBBBBBBBBBBBBBB', provider: 'openai', name: 'Old Month', status: 'live', spend_month: { month: '2026-11', fee_microdollars: 999 } },
      { id: 'lnk_CCCCCCCCCCCCCCCC', provider: 'google', name: 'Vertex', status: 'live', spend_month: { month: '2026-12', fee_microdollars: 500 } }
    ], '2026-12');

    expect(dba).toMatchObject({ link_count: 2, fee_microdollars: 60, broker_fee_microdollars: 40, broker_calls: 2, link_token_microdollars: 20, link_token_calls: 1 });
    const lines = formatOpenaiUsageReport({
      month: '2026-12',
      openai: { project_id: null, costs: { total_usd: 2, currency: 'usd', buckets: 2, truncated: false }, completions: { input_tokens: 1000, output_tokens: 250, cached_input_tokens: 300, requests: 5, buckets: 1, truncated: false } },
      dba
    });
    const text = lines.join('\n');
    expect(text).toContain('$2.0000 USD');
    expect(text).toContain('lnk_AAAAAAAAAAAAAAAA (Prod OpenAI, live): 60 µ$');
    expect(text).toContain('never sent to devicebasedauth.org');
  });
});
