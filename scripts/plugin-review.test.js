import { describe, it, expect } from 'vitest';
import Ajv from 'ajv';
import { pluginReview } from './plugin-review.mjs';
import { readPluginSource, GATEWAY_URL } from './plugin-builds.mjs';
import { COMPOSITE_TOOLS, GATEWAY_SITE_TOOLS } from '../src/services/gateway.js';

const source = readPluginSource();
const { snapshot, template } = pluginReview(source.plugin);
const review = JSON.parse(snapshot['review.json']);

describe('shared plugin directory review kit (B17 VX8)', () => {
  it('keeps all five positive and three negative workflows valid against the real tool catalog', () => {
    const ajv = new Ajv({ strict: false });
    const tools = new Map([...COMPOSITE_TOOLS, ...GATEWAY_SITE_TOOLS].map(t => [t.name, t]));
    expect(review.cases.map(c => c.id)).toEqual(['P1', 'P2', 'P3', 'P4', 'P5', 'N1', 'N2', 'N3']);
    expect(review.cases.filter(c => c.kind === 'positive')).toHaveLength(5);
    expect(review.cases.filter(c => c.kind === 'negative')).toHaveLength(3);
    for (const test of review.cases) {
      expect(test.setup.length).toBeGreaterThan(20);
      expect(test.prompt.length).toBeGreaterThan(20);
      expect(test.expected.length).toBeGreaterThanOrEqual(2);
      for (const call of test.calls) {
        expect(tools.has(call.name), `${test.id}: ${call.name}`).toBe(true);
        const validate = ajv.compile(tools.get(call.name).inputSchema);
        expect(validate(call.arguments), `${test.id}: ${JSON.stringify(validate.errors)}`).toBe(true);
      }
    }
    // A renamed scope or newly write-capable example must be reviewed before publication.
    expect(tools.get('cronly_run_job').scopes).toEqual(['cronly:run']);
    for (const test of review.cases.filter(c => ['P1', 'P2', 'P3', 'P4'].includes(c.id))) {
      for (const call of test.calls) expect(tools.get(call.name).annotations.readOnlyHint).toBe(true);
    }
  });

  it('uses current source URLs and keeps mutable live evidence outside the snapshot', () => {
    expect(review.plugin).toMatchObject({ name: source.plugin.name, version: source.plugin.version, gateway: GATEWAY_URL,
      privacy_url: source.plugin.privacy_url, terms_url: source.plugin.terms_url, support_url: source.plugin.support_url });
    expect(snapshot['results.json']).toBeUndefined();
    const results = JSON.parse(template['results.json']);
    expect(results.ci_run).toBeNull(); expect(results.video_url).toBeNull();
    expect(results.hosts.map(h => h.host)).toEqual(['Claude', 'ChatGPT', 'Codex', 'Microsoft 365 Copilot', 'Antigravity', 'Gemini CLI', 'Power Platform']);
    for (const host of results.hosts) {
      expect(host.host_version).toBeNull(); expect(host.checked_at).toBeNull();
      expect(host.cases.map(c => c.id)).toEqual(review.cases.map(c => c.id));
      for (const test of host.cases) expect(test).toMatchObject({ outcome: 'not_run', evidence: null });
    }
  });
});
