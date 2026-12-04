// dba-docs/1 vectors (spec/docs-manifest.md): the kit's validator and the JSON Schema agree.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { manifestProblems } from '../packages/docs-kit/src/manifest.js';

const vectors = JSON.parse(readFileSync(new URL('./vectors/docs-manifest.json', import.meta.url)));
const schema = JSON.parse(readFileSync(new URL('./docs-manifest.schema.json', import.meta.url)));
const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);

describe('docs manifest vectors', () => {
  for (const vector of vectors.valid) it(`valid: ${vector.name}`, () => {
    expect(manifestProblems(vector.manifest)).toEqual([]);
    expect(validate(vector.manifest), JSON.stringify(validate.errors)).toBe(true);
  });
  for (const vector of vectors.invalid) it(`invalid: ${vector.name}`, () => {
    const problems = manifestProblems(vector.manifest);
    expect(problems.some(problem => problem.includes(vector.problem)), problems.join('\n')).toBe(true);
    expect(validate(vector.manifest)).toBe(false);
  });
  it('the published manifest and its shards validate', () => {
    const head = JSON.parse(readFileSync(new URL('../frontend/docs/manifest.json', import.meta.url)));
    expect(validate(head), JSON.stringify(validate.errors)).toBe(true);
    for (const shard of head.shards || []) {
      const part = JSON.parse(readFileSync(new URL(`../frontend${shard}`, import.meta.url)));
      expect(validate(part), `${shard} ${JSON.stringify(validate.errors)}`).toBe(true);
      expect(manifestProblems(part)).toEqual([]);
    }
  });
});
