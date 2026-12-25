/** Helpers written out twice (scripts/copied-helpers.mjs): none today, and the check finds the next one. */
import { describe, it, expect } from 'vitest';
import { copies, helperSources, SCOPES } from './copied-helpers.mjs';

const CUT = "(value, len = 200) => typeof value === 'string' ? value.slice(0, len) : undefined";

describe('copied helpers', () => {
  it('has one copy of each helper: import it, or move it to a module both can import', () => {
    for (const dirs of SCOPES) expect(copies(helperSources(dirs)), dirs.join(', ')).toEqual([]);
  });

  it('finds the same function and the same pattern under another name', () => {
    expect(copies([
      ['a.js', `const cut = ${CUT};\nexport const ID = /^[a-z0-9_-]{4,120}$/;`],
      ['b.js', `export const short = ${CUT};\nconst NAME = /^[a-z0-9_-]{4,120}$/;`]
    ])).toEqual([['a.js cut', 'b.js short'], ['a.js ID', 'b.js NAME']]);
  });

  it('passes over short ones, and functions that use something of their own file', () => {
    const own = limit => `const LIMIT = ${limit};\nconst cut = value => String(value ?? '').trim().slice(0, LIMIT);\nconst id = x => x;`;
    expect(copies([['a.js', own(5)], ['b.js', own(9)]])).toEqual([]);
  });
});
