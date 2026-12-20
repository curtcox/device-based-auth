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
];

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
      counts[check.name][result.filePath] = (counts[check.name][result.filePath] ?? 0) + 1;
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

/** Totals per check, for the summary line. */
export const totals = counts => Object.fromEntries(Object.entries(counts).map(([name, files]) => [name, Object.values(files).reduce((a, b) => a + b, 0)]));
