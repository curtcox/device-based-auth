import { describe, it, expect } from 'vitest';
import { CODE_WORDS, drawWords } from './word-code.js';

/** How many letters to change, add or drop to get from one word to the other. */
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (const [i, x] of [...a].entries()) row = [...b].reduce((next, y, j) => [...next, Math.min(row[j + 1] + 1, next[j] + 1, row[j] + (x === y ? 0 : 1))], [i + 1]);
  return row.at(-1);
}

describe('word codes', () => {
  it('has 256 words, one for each byte, that are hard to mistake for each other', () => {
    expect(CODE_WORDS).toHaveLength(256);
    expect(new Set(CODE_WORDS.map(w => w.slice(0, 4))).size).toBe(256);
    const alike = CODE_WORDS.flatMap((a, i) => CODE_WORDS.slice(i + 1).filter(b => distance(a, b) < 3).map(b => `${a}/${b}`));
    expect(alike).toEqual([]);
  });

  it('draws four words, and not the same ones again', () => {
    const codes = Array.from({ length: 20 }, () => drawWords());
    for (const code of codes) { expect(code).toHaveLength(4); expect(code.every(w => CODE_WORDS.includes(w))).toBe(true); }
    expect(new Set(codes.map(c => c.join(' '))).size).toBe(20);
  });
});
