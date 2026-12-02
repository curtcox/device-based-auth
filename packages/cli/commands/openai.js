/**
 * `dba openai usage` (STATUS B17 VX10, OA9 §12.2): queries OpenAI's organization Costs and
 * Completions Usage APIs locally with OPENAI_ADMIN_KEY (never sent to DBA) and prints totals
 * beside this account's OpenAI link fees from DBA.
 */
import { UsageError } from '../errors.js';
import { fetchOpenaiUsage, summarizeDbaOpenaiLinks, formatOpenaiUsageReport } from '../openai-usage.js';
import { out, note, usableDevice } from './profile.js';

export async function openaiCommand(profile, { options, positionals }) {
  if (positionals[0] !== 'usage') {
    throw new UsageError('Usage: dba openai usage [--month YYYY-MM] [--project proj_…] [--openai-origin URL] [--openai-only] [--json]');
  }
  const openai = await fetchOpenaiUsage({
    adminKey: process.env.OPENAI_ADMIN_KEY,
    month: options.month,
    projectId: options.project,
    origin: options['openai-origin'] || 'https://api.openai.com'
  });

  let dba = null;
  if (!options['openai-only']) {
    const apiKey = process.env.DBA_API_KEY?.trim();
    let auth = null;
    if (apiKey) auth = { apiKey };
    else {
      try { auth = { device: await usableDevice(profile) }; } catch { auth = null; }
    }
    if (auth) {
      const listed = await profile.client.request('GET', '/api/v1/links', auth);
      dba = summarizeDbaOpenaiLinks(listed.items || [], openai.month);
    } else {
      note('dba openai usage: no DBA_API_KEY or enrolled device found; showing OpenAI totals only.');
    }
  }

  if (options.json) {
    out(JSON.stringify({ month: openai.month, openai, dba }, null, 2));
    return;
  }
  for (const line of formatOpenaiUsageReport({ month: openai.month, openai, dba })) out(line);
}
