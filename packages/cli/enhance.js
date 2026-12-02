/**
 * Unified vendor porting and embedded-secret checker for hashbin.org enhancements (STATUS B17 VX12;
 * todo/vendor_integrations.md §4 VX12, todo/anthropic_integration.md §12.2,
 * todo/openai_integration.md §14.2, todo/google_integration.md §16).
 *
 * Pure and dependency-free so `dba enhance-check` and sibling tools can share one porting table.
 */

export const PORTING_RULES = Object.freeze([
  // Hard errors: embedded secrets must never be published to hashbin.org.
  {
    id: 'secret.anthropic', vendor: 'anthropic', severity: 'error',
    pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
    title: 'Embedded Anthropic API key',
    replacement: 'Remove the key and call DBA\'s model broker (/api/v1/claude/messages) through the embeddable frame.'
  },
  {
    id: 'secret.openai', vendor: 'openai', severity: 'error',
    pattern: /\bsk-(?!ant-)(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g,
    title: 'Embedded OpenAI API key',
    replacement: 'Remove the key and call DBA\'s model broker (/api/v1/openai/responses) through the embeddable frame.'
  },
  {
    id: 'secret.google', vendor: 'google', severity: 'error',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    title: 'Embedded Google API key',
    replacement: 'Remove the key and call DBA\'s model broker (/api/v1/gemini/generate) through the embeddable frame.'
  },
  {
    id: 'secret.github', vendor: 'github', severity: 'error',
    pattern: /\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    title: 'Embedded GitHub token',
    replacement: 'Remove the token; use DBA workload credentials or a DBA-governed GitHub grant.'
  },
  {
    id: 'secret.dba', vendor: 'dba', severity: 'error',
    pattern: /\b(?:dbak|dbag|dbae)_[A-Za-z0-9_-]{16,}\b/g,
    title: 'Embedded devicebasedauth.org secret key or token',
    replacement: 'Never embed DBA API keys, agent keys or enrollment tokens in published pages; use the embeddable frame (/frame/v1.1/).'
  },
  {
    id: 'secret.env_literal', vendor: 'shared', severity: 'error',
    pattern: /\b(?:GEMINI_API_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY)\s*[:=]\s*(['"`])(?!\s*\1)(?!YOUR_|REPLACE_|<|process\.env)[^'"`\s]{12,}\1/g,
    title: 'Hardcoded vendor API key assignment',
    replacement: 'Remove the literal vendor key and call DBA\'s model broker through the embeddable frame.'
  },
  // Porting warnings: host-specific runtime calls that break outside their original AI host.
  {
    id: 'claude.runtime', vendor: 'anthropic', severity: 'warn',
    pattern: /\bwindow\.(?:claude|storage)\b/g,
    title: 'Claude artifact runtime call',
    replacement: 'Port window.storage / window.claude calls to Hashbin storage and the DBA embeddable frame (/frame/v1.1/).'
  },
  {
    id: 'openai.widget', vendor: 'openai', severity: 'warn',
    pattern: /\bwindow\.openai(?:\.(?:callTool|setWidgetState|uploadFile|requestCheckout))?\b/g,
    title: 'ChatGPT widget runtime call (window.openai)',
    replacement: 'Port callTool/setWidgetState/uploadFile to direct site calls through the DBA frame; remove requestCheckout and link to the site\'s top-up page.'
  },
  {
    id: 'mcp_apps.bridge', vendor: 'shared', severity: 'warn',
    pattern: /(['"`])ui\/(?:initialize|notifications\/[a-z-]+|callTool|open-link)\1/g,
    title: 'MCP Apps host bridge message',
    replacement: 'Replace MCP Apps ui/* postMessage calls with direct DBA frame requests when running standalone on hashbin.org.'
  },
  {
    id: 'google.gemini_client', vendor: 'google', severity: 'warn',
    pattern: /\b(?:GEMINI_API_KEY|GoogleGenAI|GoogleGenerativeAI)\b|https:\/\/generativelanguage\.googleapis\.com\//g,
    title: 'Google AI Studio / Gemini browser SDK reference',
    replacement: 'Replace browser Gemini API key usage with DBA\'s model broker (/api/v1/gemini/generate) through the embeddable frame.'
  },
  {
    id: 'vendor.direct_api', vendor: 'shared', severity: 'warn',
    pattern: /https:\/\/api\.(?:anthropic|openai)\.com\//g,
    title: 'Direct model vendor API URL',
    replacement: 'Route model calls through DBA\'s broker (/api/v1/claude/messages or /api/v1/openai/responses) so credentials stay device-bound and capped.'
  },
  {
    id: 'vendor.origin_fetch', vendor: 'shared', severity: 'warn',
    pattern: /https:\/\/(?:claude\.ai|chatgpt\.com)\//g,
    title: 'AI-vendor origin URL reference',
    replacement: 'Our servers and published hashbin pages must not fetch claude.ai or chatgpt.com origins.'
  }
]);

function lineColumn(text, offset) {
  let line = 1; let lastBreak = -1;
  for (let i = 0; i < offset; i++) {
    if (text.charCodeAt(i) === 10) { line += 1; lastBreak = i; }
  }
  return { line, column: offset - lastBreak };
}

/**
 * Scan one source string against the unified VX12 porting and secret table.
 * Never returns the matched secret value itself (redacts error matches).
 */
export function checkEnhanceSource(text, file = '<stdin>') {
  const source = String(text ?? '');
  const findings = [];
  for (const rule of PORTING_RULES) {
    const regex = new RegExp(rule.pattern.source, rule.pattern.flags);
    for (const match of source.matchAll(regex)) {
      const { line, column } = lineColumn(source, match.index ?? 0);
      findings.push({
        file, line, column, id: rule.id, vendor: rule.vendor, severity: rule.severity,
        title: rule.title, replacement: rule.replacement,
        ...(rule.severity === 'warn' ? { snippet: match[0].slice(0, 80) } : {})
      });
    }
  }
  findings.sort((a, b) => a.line - b.line || a.column - b.column || a.id.localeCompare(b.id));
  const errors = findings.filter(f => f.severity === 'error').length;
  const warnings = findings.filter(f => f.severity === 'warn').length;
  return { file, ok: errors === 0, errors, warnings, findings };
}

/** Format one or more file reports as plain human-readable text. */
export function formatEnhanceReport(reports) {
  const lines = [];
  let errors = 0; let warnings = 0;
  for (const r of reports) {
    errors += r.errors; warnings += r.warnings;
    for (const f of r.findings) {
      lines.push(`${f.file}:${f.line}:${f.column} ${f.severity.toUpperCase()} [${f.id}] ${f.title}${f.snippet ? ` (${f.snippet})` : ''}`);
      lines.push(`  → ${f.replacement}`);
    }
  }
  if (!lines.length) return `OK: ${reports.length} file${reports.length === 1 ? '' : 's'} checked, no embedded secrets or vendor-host calls found.`;
  lines.push(`Summary: ${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'} across ${reports.length} file${reports.length === 1 ? '' : 's'}.`);
  return lines.join('\n');
}
