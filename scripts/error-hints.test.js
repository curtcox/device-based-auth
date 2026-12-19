import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { collectErrors } from '../packages/docs-kit/node/index.mjs';
import { sourceFiles } from '../packages/docs-kit/node/errors.mjs';
import { ERROR_HINTS, errorHint } from './error-hints.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const codes = [...collectErrors([`${ROOT}src`, `${ROOT}packages/verify/src`], ROOT).keys()];

describe('error hints', () => {
  it('says how to fix every error the API can answer (add a new code to scripts/error-hints*.mjs)', () => {
    expect(codes.filter(code => !errorHint(code))).toEqual([]);
  });
  it('has no hint for a code that no longer exists', () => {
    // The verifier and the CLI answer a few codes of their own, without ApiError or assert.
    const text = ['packages/verify/src', 'packages/cli'].flatMap(dir => sourceFiles(`${ROOT}${dir}`)).map(file => readFileSync(file, 'utf8')).join('\n');
    expect(Object.keys(ERROR_HINTS).filter(code => !codes.includes(code) && !text.includes(code))).toEqual([]);
  });
});
