import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import * as espree from 'espree';
import estraverse from 'estraverse';
import { ACCOUNT_OPERATIONS } from './durable-objects/account/operations.js';
import { operationDifferences } from './durable-objects/account-do.js';

const DECLARED = new Set(Object.values(ACCOUNT_OPERATIONS).flat());

/**
 * Every rpc(env.ACCOUNTS, id, op) in the repository's JavaScript: the operation names it can pass
 * (a literal, or each branch of a conditional of literals), or null when it computes one otherwise.
 */
function accountCalls() {
  const files = execSync("git ls-files 'src/*.js' 'test-utils/*.js' 'scripts/*.mjs'", { encoding: 'utf8' }).trim().split('\n').filter(f => !f.startsWith('src/vendor/'));
  const calls = [];
  const names = node => node.type === 'Literal' && typeof node.value === 'string' ? [node.value]
    : node.type === 'ConditionalExpression' ? [names(node.consequent), names(node.alternate)].every(Array.isArray) ? [...names(node.consequent), ...names(node.alternate)] : null
      : null;
  for (const file of files) {
    const ast = espree.parse(readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module', loc: true });
    estraverse.traverse(ast, {
      enter(node) {
        if (node.type !== 'CallExpression' || node.callee.name !== 'rpc' || node.arguments.length < 3) return;
        if (node.arguments[0].type !== 'MemberExpression' || node.arguments[0].property.name !== 'ACCOUNTS') return;
        calls.push({ where: `${file}:${node.loc.start.line}`, names: names(node.arguments[2]) });
      },
      fallback: 'iteration'
    });
  }
  return calls;
}

describe('AccountDO operations (account/operations.js)', () => {
  it('reports an operation defined, declared or owned differently', () => {
    class AccountA { op_one() {} op_two_words() {} }
    class AccountB { op_three() {} }
    expect(operationDifferences({ AccountA: ['one', 'two-words'], AccountB: ['three'] }, [AccountA, AccountB])).toEqual([]);
    expect(operationDifferences({ AccountA: ['one', 'three'], AccountC: [] }, [AccountA, AccountB])).toEqual([
      'AccountC is declared but is not an operation group',
      'AccountA defines two-words, not declared for it',
      'AccountA is declared with three, which it does not define',
      'AccountB is not declared',
      'AccountB defines three, not declared for it',
    ]);
  });

  it('declares each operation once', () => {
    const all = Object.values(ACCOUNT_OPERATIONS).flat();
    expect(all.filter((op, i) => all.indexOf(op) !== i)).toEqual([]);
  });

  it('is called only with declared names, spelled as declared', () => {
    const calls = accountCalls();
    expect(calls.length).toBeGreaterThan(300);
    expect(calls.filter(call => call.names === null).map(call => call.where)).toEqual([]);
    expect(calls.flatMap(call => call.names.filter(name => !DECLARED.has(name)).map(name => `${call.where} ${name}`))).toEqual([]);
  });
});
