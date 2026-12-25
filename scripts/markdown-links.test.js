import { it, expect } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

// ^markdown-links: a plan moved from todo/ to done/ leaves links to its old place behind.
// The site's HTML pages have their own link check (packages/docs-kit); built plugin copies are skipped.
const files = execFileSync('git', ['ls-files', '*.md'], { encoding: 'utf8' }).trim().split('\n').filter(f => !/\/dist\/|^docs\/sibling-manifests\//.test(f) && existsSync(f));
const withoutCode = text => text.replace(/^(```|~~~)[\s\S]*?^\1/gm, '').replace(/`[^`\n]*`/g, '');
const LINK = /\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

/** GitHub's heading anchors: lower case, punctuation dropped, spaces to dashes, repeats numbered. */
function anchors(file) {
  const seen = new Map();
  const slugs = readFileSync(file, 'utf8').replace(/^(```|~~~)[\s\S]*?^\1/gm, '').split('\n').filter(l => /^#{1,6}\s/.test(l)).map(line => {
    const text = line.replace(/^#+\s+/, '').replace(/\s+#*\s*$/, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
    const slug = text.toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/g, '-');
    const n = seen.get(slug) ?? 0;
    seen.set(slug, n + 1);
    return n ? `${slug}-${n}` : slug;
  });
  return new Set([...slugs, ...[...readFileSync(file, 'utf8').matchAll(/<a (?:id|name)="([^"]+)"/g)].map(m => m[1])]);
}

function problem(file, link) {
  const [target, anchor] = link.split('#');
  const to = target ? path.normalize(path.join(path.dirname(file), decodeURIComponent(target))) : file;
  if (!existsSync(to)) return `${file}: ${link} (no such file)`;
  return anchor && to.endsWith('.md') && statSync(to).isFile() && !anchors(to).has(anchor) ? `${file}: ${link} (no such heading)` : null;
}

it('every relative link in a Markdown file leads to a file, and to a heading it has', () => {
  expect(files.length).toBeGreaterThan(50);
  const broken = files.flatMap(file => [...withoutCode(readFileSync(file, 'utf8')).matchAll(LINK)].map(m => m[1])
    .filter(link => !/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(link)).map(link => problem(file, link)).filter(Boolean));
  expect(broken).toEqual([]);
});
