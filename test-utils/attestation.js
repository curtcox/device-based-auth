// What the tests of attestations, certificates and signed bundles share: bytes as those formats carry
// them, and the outcome of a check as one string.
export const toBase64 = bytes => btoa(String.fromCharCode(...bytes));
export const fromBase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
export const sha256 = async bytes => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
export const sha256Base64 = async bytes => toBase64(await sha256(bytes));

/** 'ok', or "code: message" of the refusal. */
export const outcomeOf = promise => promise.then(() => 'ok', e => `${e.code}: ${e.message}`);
