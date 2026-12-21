#!/usr/bin/env node
/**
 * Upload the shared plugin skills (`packages/plugin/skills/<name>/SKILL.md`) to Anthropic's Agent
 * Skills API or OpenAI's Skills API using the caller's own credentials (task B17 VX8;
 * todo/anthropic_integration.md §7.1, todo/openai_integration.md §7.2).
 *
 * Usage:
 *   node scripts/publish-skills.mjs --provider anthropic|openai [--dry-run] [--skill <name>] [--update <skill_id>] [--base-url <url>] [--json]
 *
 * Auth:
 *   - Anthropic: ANTHROPIC_API_KEY (x-api-key) or DBA_SKILL_TOKEN (Bearer, e.g. from a DBA link)
 *   - OpenAI:    OPENAI_API_KEY or DBA_SKILL_TOKEN (Bearer)
 * Never stores or prints credentials.
 */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { PLUGIN_SOURCE, parseSkill, readPluginSource } from './plugin-builds.mjs';
import { zipFiles } from './plugin-archives.mjs';

export const PROVIDERS = Object.freeze({
  anthropic: Object.freeze({ defaultBaseUrl: 'https://api.anthropic.com', envKey: 'ANTHROPIC_API_KEY', version: '2023-06-01', beta: 'skills-2025-10-02' }),
  openai: Object.freeze({ defaultBaseUrl: 'https://api.openai.com', envKey: 'OPENAI_API_KEY' })
});

const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SKILL_ID = /^[A-Za-z0-9_-]{3,128}$/;
const MAX_DESCRIPTION = 1024;
const MAX_BODY = 20_000;
const sha256 = value => createHash('sha256').update(value).digest('hex');

function normalizeBaseUrl(raw) {
  let parsed;
  try { parsed = new URL(raw); } catch { throw new Error(`Invalid --base-url: ${raw}`); }
  const local = parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !local) throw new Error('--base-url must be https:// (or http://localhost / http://127.0.0.1 for tests)');
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

/** Parse CLI arguments into a validated options object. */
export function parseArgs(argv) {
  const opts = { provider: null, skills: [], updateId: null, baseUrl: null, dryRun: false, json: false, source: PLUGIN_SOURCE };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => { if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`); return argv[++i]; };
    if (arg === '--provider') opts.provider = next();
    else if (arg === '--skill') opts.skills.push(next());
    else if (arg === '--update') opts.updateId = next();
    else if (arg === '--base-url') opts.baseUrl = normalizeBaseUrl(next());
    else if (arg === '--source') opts.source = next();
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--json') opts.json = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!opts.provider || !Object.hasOwn(PROVIDERS, opts.provider)) {
    throw new Error(`--provider must be one of: ${Object.keys(PROVIDERS).join(', ')}`);
  }
  if (opts.updateId) {
    if (!SKILL_ID.test(opts.updateId)) throw new Error('Invalid --update skill id');
    if (opts.skills.length !== 1) throw new Error('--update requires exactly one --skill <name>');
  }
  opts.baseUrl ||= PROVIDERS[opts.provider].defaultBaseUrl;
  return opts;
}

function titleOf(skill) {
  const heading = /^#\s+(.+)$/m.exec(skill.body);
  return (heading ? heading[1].trim() : skill.name).slice(0, 128);
}

/** Load and validate skills from the shared plugin source. */
export function loadSkills(sourceDir = PLUGIN_SOURCE, only = []) {
  const { skills: raw } = readPluginSource(sourceDir);
  const parsed = raw.map(({ dir, text }) => {
    const skill = parseSkill(text);
    if (!skill.name || !SKILL_NAME.test(skill.name) || skill.name !== dir) {
      throw new Error(`Skill "${dir}" front matter name must match its directory (${SKILL_NAME})`);
    }
    if (!skill.description || skill.description.length > MAX_DESCRIPTION) {
      throw new Error(`Skill "${dir}" description must be 1–${MAX_DESCRIPTION} characters`);
    }
    if (skill.body.length > MAX_BODY) {
      throw new Error(`Skill "${dir}" body exceeds ${MAX_BODY} characters`);
    }
    return { dir, text, ...skill, title: titleOf(skill), bytes: Buffer.byteLength(text), sha256: sha256(text) };
  });
  if (!only.length) return parsed;
  const known = new Map(parsed.map(s => [s.dir, s]));
  return [...new Set(only)].map(name => {
    const found = known.get(name);
    if (!found) throw new Error(`Unknown skill "${name}" (available: ${parsed.map(s => s.dir).join(', ')})`);
    return found;
  });
}

/** Build the HTTP endpoint, headers and multipart FormData body for one skill upload. */
export function buildUploadRequest(provider, skill, { baseUrl, updateId = null, token = '', bearer = false }) {
  const spec = PROVIDERS[provider];
  const base = baseUrl || spec.defaultBaseUrl;
  const endpoint = updateId ? `${base}/v1/skills/${encodeURIComponent(updateId)}/versions` : `${base}/v1/skills`;
  const form = new FormData();
  if (provider === 'anthropic') {
    if (!updateId) form.append('display_title', skill.title);
    form.append('files[]', new File([skill.text], `${skill.dir}/SKILL.md`, { type: 'text/markdown' }), `${skill.dir}/SKILL.md`);
    const headers = { 'anthropic-version': spec.version, 'anthropic-beta': spec.beta, ...(bearer ? { Authorization: `Bearer ${token}` } : { 'x-api-key': token }) };
    return { endpoint, headers, body: form };
  }
  const archive = zipFiles({ [`${skill.dir}/SKILL.md`]: skill.text });
  form.append('files', new File([archive], `${skill.dir}.zip`, { type: 'application/zip' }), `${skill.dir}.zip`);
  return { endpoint, headers: { Authorization: `Bearer ${token}` }, body: form, archiveBytes: archive.length, archiveSha256: sha256(archive) };
}

/** Publish (or dry-run) skills to Anthropic or OpenAI using caller-provided credentials. */
export async function publishSkills(options, { fetchImpl = fetch, env = process.env } = {}) {
  const provider = options.provider;
  if (!provider || !Object.hasOwn(PROVIDERS, provider)) {
    throw new Error(`provider must be one of: ${Object.keys(PROVIDERS).join(', ')}`);
  }
  const spec = PROVIDERS[provider];
  const baseUrl = normalizeBaseUrl(options.baseUrl || spec.defaultBaseUrl);
  const skills = loadSkills(options.source || PLUGIN_SOURCE, options.skills || []);
  if (options.updateId && skills.length !== 1) throw new Error('--update requires exactly one --skill <name>');

  const updateId = options.updateId || null;
  if (options.dryRun) return { provider, dry_run: true, skills: skills.map(skill => dryRunEntry(provider, skill, { baseUrl, updateId })) };
  const { token, bearer } = credentials(provider, options, env);
  const results = [];
  for (const skill of skills) results.push(await uploadSkill(provider, skill, { baseUrl, updateId, token, bearer }, fetchImpl));
  return { provider, dry_run: false, results };
}

/** What a dry run reports for one skill: what would be sent, and where. */
function dryRunEntry(provider, skill, { baseUrl, updateId }) {
  const req = buildUploadRequest(provider, skill, { baseUrl, updateId });
  return { name: skill.name, dir: skill.dir, title: skill.title, bytes: skill.bytes, sha256: skill.sha256, endpoint: req.endpoint, ...(req.archiveBytes ? { archive_bytes: req.archiveBytes, archive_sha256: req.archiveSha256 } : {}) };
}

/** The caller's token, from the options or the environment: a Bearer token (DBA_SKILL_TOKEN) wins over an API key. */
function credentials(provider, options, env) {
  const spec = PROVIDERS[provider];
  const bearerToken = options.bearerToken || env.DBA_SKILL_TOKEN || '';
  const apiKey = options.apiKey || env[spec.envKey] || '';
  const token = bearerToken || apiKey;
  if (!token) {
    throw new Error(`Set ${spec.envKey} (or DBA_SKILL_TOKEN for a Bearer token) to publish to ${provider}, or pass --dry-run`);
  }
  return { token, bearer: Boolean(bearerToken) || provider === 'openai' };
}

/** Upload one skill; a refusal throws with the provider's own message. */
async function uploadSkill(provider, skill, request, fetchImpl) {
  const { endpoint, headers, body } = buildUploadRequest(provider, skill, request);
  const response = await fetchImpl(endpoint, { method: 'POST', headers, body, redirect: 'manual' });
  const text = await response.text();
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = { raw: text.slice(0, 500) }; }
  if (!response.ok) {
    const detail = parsed?.error?.message || parsed?.message || text.slice(0, 200) || `HTTP ${response.status}`;
    throw new Error(`${provider} rejected skill "${skill.name}" (HTTP ${response.status}): ${detail}`);
  }
  return { name: skill.name, dir: skill.dir, endpoint, status: response.status, id: parsed?.id ?? parsed?.skill_id ?? null, version: parsed?.version ?? parsed?.latest_version ?? null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const report = await publishSkills(opts);
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else if (report.dry_run) {
      for (const s of report.skills) console.log(`[dry-run] ${report.provider} ${s.name} -> ${s.endpoint} (${s.bytes} B, sha256=${s.sha256.slice(0, 12)})`);
    } else {
      for (const r of report.results) console.log(`published ${report.provider} ${r.name} -> ${r.endpoint} (id=${r.id ?? 'n/a'}, version=${r.version ?? 'n/a'})`);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
