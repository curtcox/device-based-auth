/**
 * This repository's own ESLint rules (todo/architecture_hygiene.md B3), installed as a local
 * package (package.json: "eslint-plugin-dba": "file:scripts/eslint-plugin-dba") so editors and
 * `npx eslint` find them as well as `npm run lint`.
 */
const SECOND = 1000;
const MS_UNITS = new Map([[60 * SECOND, 'MINUTE'], [3600 * SECOND, 'HOUR'], [86400 * SECOND, 'DAY'], [604800 * SECOND, 'WEEK']]);
const S_UNITS = new Map([[3600, 'HOUR_SECONDS'], [86400, 'DAY_SECONDS']]);

const UNIT_NAME = /^(?:SECOND|MINUTE|HOUR|DAY|WEEK)(?:_MS|_SECONDS)?$/;
const isNumber = node => node.type === 'Literal' && typeof node.value === 'number';
/** The value of a product of number literals (`24 * 60 * 60 * 1000`), or undefined. */
function product(node) {
  if (isNumber(node)) return node.value;
  if (node.type !== 'BinaryExpression' || node.operator !== '*') return undefined;
  const left = product(node.left); const right = product(node.right);
  return left === undefined || right === undefined ? undefined : left * right;
}
const factors = node => node.type === 'BinaryExpression' ? [...factors(node.left), ...factors(node.right)] : [node.value];

/** What a duration literal should be written as, or undefined when it is not one. */
function durationName(node) {
  const value = product(node);
  if (value === undefined) return undefined;
  const parts = node.type === 'BinaryExpression' ? factors(node) : [value];
  // A whole number of units in ms: 60000, 3_600_000, 7 * 86400000, 5 * 60 * 1000.
  for (const [unit, name] of [...MS_UNITS].reverse()) {
    if (value % unit !== 0) continue;
    if (parts.length === 1 && MS_UNITS.has(value)) return name;
    if (parts.length > 1 && parts.some(p => MS_UNITS.has(p) || p === SECOND) && parts.some(p => p === 60 || p === 24 || p === 3600 || p === 86400 || MS_UNITS.has(p))) return `n * ${name}`;
  }
  // Seconds written out: 24 * 60 * 60, 60 * 60.
  if (parts.length > 1 && S_UNITS.has(value) && parts.every(p => p === 60 || p === 24 || p === 3600)) return S_UNITS.get(value);
  return undefined;
}

const durationLiteral = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Durations come from src/utils/time.js, not literals or products of literals.' },
    schema: [],
    messages: {
      duration: 'Duration literal: write {{name}} from src/utils/time.js (or a named limit in src/utils/limits.js).',
      unit: 'Time unit {{name}} is defined in src/utils/time.js: import it instead of defining a copy.',
    },
  },
  create(context) {
    const check = node => {
      // Only the outermost product: `24 * 60 * 60 * 1000` is one duration, not four.
      if (node.parent?.type === 'BinaryExpression' && node.parent.operator === '*' && product(node.parent) !== undefined) return;
      const name = durationName(node);
      if (name) context.report({ node, messageId: 'duration', data: { name } });
    };
    return {
      Literal: node => { if (isNumber(node)) check(node); },
      BinaryExpression: node => { if (node.operator === '*') check(node); },
      VariableDeclarator: node => { if (node.id.type === 'Identifier' && UNIT_NAME.test(node.id.name)) context.report({ node: node.id, messageId: 'unit', data: { name: node.id.name } }); },
    };
  },
};

const MONEY_NAME = /microdollars|_mud$|^(?:amount|price|cost|fee|credit|balance|allowance)$|(?:Price|Cost|Fee|Credit|Amount)$|_(?:price|cost|fee|credit|amount)$/i;
/** The name a number literal is given: `x = 5`, `{ x: 5 }`, `x ?? 5` as a default, or undefined. */
function nameOf(node) {
  const parent = node.parent;
  if (parent?.type === 'VariableDeclarator' && parent.init === node && parent.id.type === 'Identifier') return parent.id.name;
  if (parent?.type === 'Property' && parent.value === node && !parent.computed) return parent.key.name ?? parent.key.value;
  if (parent?.type === 'AssignmentPattern' && parent.right === node && parent.left.type === 'Identifier') return parent.left.name;
  return undefined;
}

const moneyLiteral = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Prices live in src/utils/pricing.js, rates in src/utils/cost-policy.js, money limits in src/utils/limits.js.' },
    schema: [],
    messages: { money: 'Money literal {{value}} for {{name}}: name it in src/utils/pricing.js, cost-policy.js or limits.js and import it.' },
  },
  create(context) {
    return {
      Literal(node) {
        if (!isNumber(node) || node.value === 0) return;
        const name = nameOf(node);
        if (name && MONEY_NAME.test(String(name))) context.report({ node, messageId: 'money', data: { name, value: node.raw } });
      },
    };
  },
};

module.exports = { rules: { 'duration-literal': durationLiteral, 'money-literal': moneyLiteral } };
