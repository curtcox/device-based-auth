/** Ask `check` every 10 ms until it says something true, for up to 5 seconds; resolves with what it said. */
export async function waitFor(check, what = 'condition') {
  for (let i = 0; i < 500; i++) { const value = check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw new Error(`timed out waiting for ${what}`);
}
