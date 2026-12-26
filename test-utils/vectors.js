import { readFileSync } from 'node:fs';

/** The conformance vectors in spec/vectors/<name>.json. */
export const vectors = name => JSON.parse(readFileSync(new URL(`../spec/vectors/${name}.json`, import.meta.url)));
