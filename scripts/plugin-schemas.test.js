import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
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
