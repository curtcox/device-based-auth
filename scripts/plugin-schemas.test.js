import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import AjvDraft04 from 'ajv-draft-04';
import addFormats from 'ajv-formats';
import { buildPlugins, readPluginSource } from './plugin-builds.mjs';

const built = buildPlugins(readPluginSource());
const ajv = new Ajv2020({ allErrors: true });

describe('Agent Plugins 1.0.0 compatibility (B17 VX8)', () => {
  for (const name of ['plugin', 'mcp']) {
    const schema = JSON.parse(readFileSync(`test-utils/schemas/agent-plugins-1.0.0/${name}.schema.json`, 'utf8'));
    const validate = ajv.compile(schema);
    const document = JSON.parse(built[`openai/${name}.json`]);

    it(`${name}.json passes the published schema`, () => {
      expect(validate(document), JSON.stringify(validate.errors)).toBe(true);
    });

    it(`${name}.json rejects the original incompatible build`, () => {
      const old = structuredClone(document);
      if (name === 'plugin') Object.assign(old, { skills: './skills', mcpServers: './mcp.json' });
      else delete old.$schema;
      expect(validate(old)).toBe(false);
    });
  }
});

describe('Microsoft package schema compatibility (B17 VX8)', () => {
  // Microsoft's published draft-04 schemas also use newer annotation keywords. Keep their
  // validation rules intact while allowing those annotations.
  const draft04 = new AjvDraft04({ strict: false, allErrors: true, logger: false });
  addFormats(draft04);
  const read = file => JSON.parse(readFileSync(`test-utils/schemas/microsoft/${file}.json`, 'utf8'));
  for (const [name, version] of [['manifest', 'teams-v1.30'], ['declarativeAgent', 'declarative-agent-v1.9'], ['ai-plugin', 'copilot-plugin-v2.4']]) {
    const schema = read(`${version}.schema`);
    // The full Teams schema exceeds the data file limit; join its unchanged top-level maps.
    if (name === 'manifest') for (const key of ['properties', 'definitions']) schema[key] = read(`${version}.${key}`);
    const validate = draft04.compile(schema);
    it(`${name}.json passes the published schema`, () => {
      expect(validate(JSON.parse(built[`microsoft/${name}.json`])), JSON.stringify(validate.errors)).toBe(true);
    });
  }

  it('uses dynamic MCP discovery and includes every local package reference', () => {
    const plugin = JSON.parse(built['microsoft/ai-plugin.json']);
    expect(plugin.functions).toEqual([]);
    expect(plugin.runtimes).toHaveLength(1);
    expect(plugin.runtimes[0]).toMatchObject({ type: 'RemoteMCPServer', run_for_functions: ['*'] });
    const manifest = JSON.parse(built['microsoft/manifest.json']);
    const agent = JSON.parse(built['microsoft/declarativeAgent.json']);
    for (const file of [manifest.icons.color, manifest.icons.outline,
      ...manifest.copilotAgents.declarativeAgents.map(a => a.file), ...agent.actions.map(a => a.file)]) {
      expect(built[`microsoft/${file}`], file).toBeDefined();
    }
    for (const { folder } of agent.agent_skills) expect(built[`microsoft/${folder}/SKILL.md`], folder).toBeDefined();
  });
});
