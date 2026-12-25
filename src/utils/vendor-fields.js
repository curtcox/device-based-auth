/** Reading fields of what a vendor sent, whose shapes are the vendor's to change. */

/** A string cut to `len` characters; undefined for anything else. */
export const cut = (value, len = 200) => typeof value === 'string' ? value.slice(0, len) : undefined;

/** An array as it is; an empty one for anything else. */
export const listOf = value => Array.isArray(value) ? value : [];
