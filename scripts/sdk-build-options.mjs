/**
 * esbuild options for the single-file browser SDK, shared by scripts/build-sdk.mjs and its drift
 * test. Whitespace, syntax and local identifiers are minified (net-followups #5: the bundle had
 * reached 63.4 of its limit, then 64 KB); exported names stay as they are. The readable sources are
 * packages/browser-sdk and packages/verify, which the banner names.
 * @param {string} version the SDK VERSION
 */
export function sdkBuildOptions(version) {
  return { entryPoints: ['packages/browser-sdk/dba.js'], bundle: true, format: 'esm', target: 'es2022', write: false,
    minifyWhitespace: true, minifySyntax: true, minifyIdentifiers: true, legalComments: 'none',
    banner: { js: `// devicebasedauth.org browser SDK v${version}. Built by scripts/build-sdk.mjs from packages/browser-sdk and packages/verify (minified). MIT.` } };
}
