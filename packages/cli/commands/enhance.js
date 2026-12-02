/** `dba enhance-check`: check local HTML/JS files against the VX12 porting & secret table. */
import { readFileSync } from 'node:fs';
import { UsageError } from '../errors.js';
import { checkEnhanceSource, formatEnhanceReport } from '../enhance.js';
import { out } from './profile.js';

export async function enhanceCheck(_profile, parsed) {
  const paths = parsed.positionals;
  if (!paths.length) throw new UsageError('Usage: dba enhance-check [--strict] [--json] <file... | ->');
  const reports = paths.map(path => {
    const text = path === '-' ? readFileSync(0, 'utf8') : readFileSync(path, 'utf8');
    return checkEnhanceSource(text, path === '-' ? '<stdin>' : path);
  });
  const errors = reports.reduce((n, r) => n + r.errors, 0);
  const warnings = reports.reduce((n, r) => n + r.warnings, 0);
  const ok = errors === 0 && (!parsed.options.strict || warnings === 0);
  if (parsed.options.json) out(JSON.stringify({ ok, errors, warnings, files: reports }, null, 2));
  else out(formatEnhanceReport(reports));
  if (!ok) process.exitCode = 1;
}
