// B17 VX8: a common directory review kit, with explicit unrun evidence for every host.
import { readFileSync } from 'node:fs';
import { GATEWAY_URL } from './plugin-builds.mjs';

const json = value => `${JSON.stringify(value, null, 2)}\n`;

/** Build public review instructions/cases and a separate editable live-evidence template. */
export function pluginReview(plugin) {
  const cases = JSON.parse(readFileSync(new URL('../packages/plugin/review/cases.json', import.meta.url), 'utf8'));
  const readme = readFileSync(new URL('../packages/plugin/review/README.md', import.meta.url), 'utf8');
  const hosts = ['Claude', 'ChatGPT', 'Codex', 'Microsoft 365 Copilot', 'Antigravity', 'Gemini CLI', 'Power Platform'];
  const review = { ...cases, plugin: { name: plugin.name, version: plugin.version, gateway: GATEWAY_URL,
    privacy_url: plugin.privacy_url, terms_url: plugin.terms_url, support_url: plugin.support_url }, checksum_inventory: 'manifest.json' };
  const results = { format: 'dba-plugin-review-results/1', version: plugin.version, ci_run: null, video_url: null,
    hosts: hosts.map(host => ({ host, host_version: null, checked_at: null,
      cases: cases.cases.map(({ id }) => ({ id, outcome: 'not_run', evidence: null })) })) };
  return { snapshot: { 'review.md': readme, 'review.json': json(review) }, template: { 'results.json': json(results) } };
}
