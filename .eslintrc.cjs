module.exports = {
  root: true, env: { es2022: true, browser: true, node: true },
  parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  extends: ['eslint:recommended'],
  globals: { crypto: 'readonly', structuredClone: 'readonly', CompressionStream: 'readonly', DecompressionStream: 'readonly' },
  rules: {
    // readFile(0) (fs/promises or fs) fails when stdin is a pipe: use text(process.stdin) from
    // node:stream/consumers (docs/ops/build-guards.md, problem 5).
    'no-restricted-syntax': ['error',
      { selector: "CallExpression[callee.name='readFile'][arguments.0.value=0]", message: 'readFile(0) fails on a piped stdin: use text(process.stdin) from node:stream/consumers.' },
      { selector: "CallExpression[callee.property.name='readFile'][arguments.0.value=0]", message: 'readFile(0) fails on a piped stdin: use text(process.stdin) from node:stream/consumers.' }],
    'no-constant-condition': ['error', { checkLoops: false }], 'no-unused-vars': ['error', { varsIgnorePattern: '^_', argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }] }
};
