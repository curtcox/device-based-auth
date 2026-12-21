/**
 * The lint ratchet: ESLint checks adopted with violations already in the tree (todo/
 * architecture_hygiene.md part B) are counted per file against scripts/lint-baseline.json, as the
 * file-size check does with its baseline. A count may never rise, and once it falls the baseline
 * must be lowered to match (`npm run lint -- --update-baseline`), so the debt only shrinks.
 * Messages of other rules are left alone. Pure functions here; scripts/lint.mjs does the I/O.
 */

export const BASELINE_PATH = 'scripts/lint-baseline.json';
export const UPDATE_HINT = 'npm run lint -- --update-baseline';

/**
 * The ratcheted checks. Each names the ESLint messages it counts; a check whose violations are
 * all gone keeps its entry, so any new one fails at once (its baseline is empty).
 */
export const CHECKS = [
  {
    name: 'name-keyed-branching',
    task: '^lint-name-branching',
    matches: m => m.ruleId === 'no-restricted-syntax' && m.message.startsWith('Name-keyed branching'),
  },
  // Copied code found by jscpd (scripts/lint.mjs runs it), counted in duplicated lines per file.
  { name: 'duplication', task: '^lint-constants', matches: m => m.ruleId === 'jscpd', weight: m => m.lines },
  // Counted by how far each function is over its limit, not by how many functions are, so a
  // function already over that grows (a switch gaining a case) fails too.
  ...['complexity', 'max-statements', 'max-lines-per-function', 'max-depth', 'max-params'].map(rule => ({
    name: rule,
    task: '^complexity-ratchet',
    matches: m => m.ruleId === rule,
    weight: excess,
  })),
];

/**
 * How far a size or complexity message is over its limit: "... has a complexity of 57. Maximum
 * allowed is 20." weighs 37. Quoted function names are skipped, so digits in them do not count.
 */
export function excess(message) {
  const numbers = message.message.replace(/'[^']*'/g, '').match(/\d+/g)?.map(Number) ?? [];
  return numbers.length >= 2 ? Math.max(1, numbers.at(-2) - numbers.at(-1)) : 1;
}

/** What jscpd scans (scripts/lint.mjs), and what it skips: tests, fakes, vendored and generated code. */
export const JSCPD_PATHS = ['src', 'packages', 'scripts', 'frontend/js'];
export const JSCPD_IGNORE = ['**/*.test.js', '**/*.test.mjs', '**/*.spec.js', 'src/vendor/**', 'test-utils/**', 'frontend/tests/**', 'packages/plugin/dist/**', 'packages/chrome-extension/device-key.js', 'packages/office-addin/device-key.js', 'packages/spfx/device-key.js', 'src/services/gateway-tools.js', 'src/services/tpm-ek-anchors.js'];
export const JSCPD_MIN_TOKENS = 70;

/**
 * jscpd's JSON report as ESLint-shaped results: one message per side of each clone, weighing its
 * lines, so countRatcheted holds duplication to the baseline like any other check.
 */
export function cloneResults(report) {
  const byFile = new Map();
  for (const clone of report.duplicates ?? []) {
    for (const [side, other] of [[clone.firstFile, clone.secondFile], [clone.secondFile, clone.firstFile]]) {
      if (!byFile.has(side.name)) byFile.set(side.name, []);
      byFile.get(side.name).push({ ruleId: 'jscpd', severity: 2, lines: clone.lines, line: side.start, message: `${clone.lines} lines copied from ${other.name}:${other.start}` });
    }
  }
  return [...byFile].map(([filePath, messages]) => ({ filePath, messages }));
}

/** The check a message belongs to, or undefined. */
export const checkFor = message => CHECKS.find(check => check.matches(message));

/**
 * Count ratcheted messages and strip them from ESLint results.
 * @param {{ filePath: string, messages: object[] }[]} results ESLint results (paths relative to root)
 * @returns {{ counts: Record<string, Record<string, number>>, results: object[] }}
 */
export function countRatcheted(results) {
  const counts = Object.fromEntries(CHECKS.map(check => [check.name, {}]));
  const kept = results.map(result => {
    const messages = [];
    for (const message of result.messages) {
      const check = checkFor(message);
      if (!check) { messages.push(message); continue; }
      counts[check.name][result.filePath] = (counts[check.name][result.filePath] ?? 0) + (check.weight?.(message) ?? 1);
    }
    const errorCount = messages.filter(m => m.severity === 2).length;
    return { ...result, messages, errorCount, warningCount: messages.length - errorCount, fatalErrorCount: messages.filter(m => m.fatal).length, fixableErrorCount: 0, fixableWarningCount: 0 };
  });
  return { counts, results: kept };
}

/**
 * Compare counts with the baseline.
 * @returns {{ grew: object[], fell: object[] }} each item { check, file, now, allowed }
 */
export function compare(counts, baseline) {
  const grew = []; const fell = [];
  for (const { name } of CHECKS) {
    const now = counts[name] ?? {}; const allowed = baseline[name] ?? {};
    for (const [file, n] of Object.entries(now)) if (n > (allowed[file] ?? 0)) grew.push({ check: name, file, now: n, allowed: allowed[file] ?? 0 });
    for (const [file, n] of Object.entries(allowed)) if ((now[file] ?? 0) < n) fell.push({ check: name, file, now: now[file] ?? 0, allowed: n });
  }
  return { grew, fell };
}

/** The baseline lowered to the current counts: entries fall or go, never rise or appear. */
export function tighten(counts, baseline) {
  const next = {};
  for (const { name } of CHECKS) {
    next[name] = {};
    for (const [file, n] of Object.entries(baseline[name] ?? {})) {
      const now = Math.min(n, counts[name]?.[file] ?? 0);
      if (now > 0) next[name][file] = now;
    }
  }
  return next;
}

/**
 * The CI step summary: each check's total now against its baseline, so a fall waiting to be locked
 * in, or a rise, shows on the run page without opening the log.
 */
export function summaryTable(counts, baseline) {
  const sum = files => Object.values(files ?? {}).reduce((a, b) => a + b, 0);
  const rows = CHECKS.map(({ name }) => {
    const now = sum(counts[name]); const allowed = sum(baseline[name]);
    const state = now > allowed ? 'rose' : now < allowed ? 'fell: run npm run lint -- --update-baseline' : now === 0 ? 'clear' : 'held';
    return `| ${name} | ${now} | ${allowed} | ${state} |`;
  });
  return ['### Lint ratchet', '', '| Check | Now | Baseline | |', '|---|---:|---:|---|', ...rows, ''].join('\n') + '\n';
}

/** Totals per check, for the summary line. */
export const totals = counts => Object.fromEntries(Object.entries(counts).map(([name, files]) => [name, Object.values(files).reduce((a, b) => a + b, 0)]));
