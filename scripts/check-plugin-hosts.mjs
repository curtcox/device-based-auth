// Native host checks for B17 VX8. No sign-in or model call: validate Claude's package and install
// and inspect Gemini's extension, and validate Microsoft's manifests in disposable profiles.
// CI pins all three command versions.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPluginSource } from './plugin-builds.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'dba-plugin-hosts-'));
// Keep host credentials out of the child environment. Both CLIs use profiles under scratch;
// invoking only management commands also avoids opening a model session or contacting MCP.
const env = {
  PATH: process.env.PATH,
  ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
  ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  CI: 'true',
  GEMINI_CLI_HOME: scratch,
  CLAUDE_CONFIG_DIR: join(scratch, 'claude'),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1'
};
const run = (command, args, input, options = {}) => {
  const result = spawnSync(command, args, { cwd: scratch, env: options.env ?? env, input, encoding: 'utf8', timeout: 30_000, maxBuffer: 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
  if (result.error) throw result.error;
  // Gemini's management commands write their reports to stderr, even when successful.
  const output = result.stdout + result.stderr;
  if (options.refused) assert.ok(result.status !== null && result.status !== 0, output);
  else assert.equal(result.status, 0, output);
  return output;
};
const claude = process.env.DBA_CLAUDE_BIN || 'claude';
const gemini = process.env.DBA_GEMINI_BIN || 'gemini';
const atk = process.env.DBA_ATK_BIN || 'atk';

try {
  const source = readPluginSource(join(root, 'packages/plugin'));
  const { name, version } = source.plugin;
  const report = JSON.parse(run(claude, ['plugin', 'validate', join(root, 'packages/plugin/dist/claude'), '--strict', '--json']));
  assert.equal(report.success, true, JSON.stringify(report));
  assert.deepEqual(report.manifest.errors, []);
  assert.deepEqual(report.manifest.warnings, []);
  assert.deepEqual(report.directory.findings, []);
  assert.equal(report.directory.incomplete, false);
  assert.equal(report.directory.failure, null);
  assert.deepEqual(report.provides.skills.slice().sort(), source.skills.map(s => `${name}:${s.dir}`).sort());
  assert.deepEqual(report.provides.mcpServers, [{ name, type: 'http', target: 'https://devicebasedauth.org/mcp/all' }]);
  console.log(`Claude ${run(claude, ['--version']).trim()}: strict validation, gateway and ${source.skills.length} skills pass`);

  // Consent applies only to our generated, hook-free source. The separate folder-trust prompt
  // still occurs with --consent; answer it in this temporary profile, never the user's profile.
  run(gemini, ['extensions', 'install', join(root, 'packages/plugin/dist/google'), '--consent', '--skip-settings'], 'y\n');
  const listed = run(gemini, ['extensions', 'list']);
  assert.ok(listed.includes(`${name} (${version})`), listed);
  assert.ok(listed.includes('Enabled (User): true'), listed);
  assert.ok(listed.includes('Enabled (Workspace): true'), listed);
  assert.ok(listed.includes('GEMINI.md'), listed);
  for (const { dir } of source.skills) assert.ok(listed.includes(`${dir}:`), listed);
  const installed = join(scratch, '.gemini/extensions', name);
  const read = file => readFileSync(join(installed, file), 'utf8');
  assert.deepEqual(JSON.parse(read('gemini-extension.json')), JSON.parse(readFileSync(join(root, 'packages/plugin/dist/google/gemini-extension.json'), 'utf8')));
  for (const { dir, text } of source.skills) {
    assert.equal(read(`skills/${dir}/SKILL.md`), text);
    assert.equal(read(`commands/dba/${dir}.toml`), readFileSync(join(root, `packages/plugin/dist/google/commands/dba/${dir}.toml`), 'utf8'));
  }
  console.log(`Gemini ${run(gemini, ['--version']).trim()}: install, enabled extension, context, gateway and ${source.skills.length} skills pass`);

  // With --manifest-file and no --validate-method, atk follows the local manifest references
  // and validates their schemas. Its authenticated Partner Center rules/test cases are a
  // separate release check. The toolkit stores its profile under HOME; give only this child
  // a disposable home and disable telemetry explicitly.
  const microsoft = join(scratch, 'microsoft');
  cpSync(join(root, 'packages/plugin/dist/microsoft'), microsoft, { recursive: true });
  const atkEnv = { PATH: env.PATH, HOME: scratch, CI: 'true', ...(env.SystemRoot ? { SystemRoot: env.SystemRoot } : {}) };
  const validateArgs = ['validate', '--manifest-file', join(microsoft, 'manifest.json'), '--telemetry', 'false'];
  const validated = run(atk, validateArgs, undefined, { env: atkEnv });
  assert.ok(validated.includes('All passed.'), validated);

  // Prove the native command follows the agent's action file instead of accepting only the
  // root Teams manifest. Restore the source even if its diagnostic changes in a future CLI.
  const actionFile = join(microsoft, 'ai-plugin.json');
  const originalAction = readFileSync(actionFile, 'utf8');
  const brokenAction = JSON.parse(originalAction);
  brokenAction.runtimes[0].spec.url = false;
  try {
    writeFileSync(actionFile, JSON.stringify(brokenAction));
    const refused = run(atk, validateArgs, undefined, { env: atkEnv, refused: true });
    assert.ok(refused.includes('ai-plugin.json'), refused);
  } finally {
    writeFileSync(actionFile, originalAction);
  }
  // Skill manifests and referenced SKILL.md metadata must be checked by the host too.
  const skillFile = join(microsoft, 'skills', source.skills[0].dir, 'SKILL.md');
  const originalSkill = readFileSync(skillFile, 'utf8');
  try {
    writeFileSync(skillFile, originalSkill.replace(/^description:.*\n/m, ''));
    const refused = run(atk, validateArgs, undefined, { env: atkEnv, refused: true });
    assert.ok(refused.includes("missing required field 'description'"), refused);
  } finally {
    writeFileSync(skillFile, originalSkill);
  }
  console.log(`Agents Toolkit ${run(atk, ['--version', '--telemetry', 'false'], undefined, { env: atkEnv }).trim()}: manifests and ${source.skills.length} skills pass; invalid action and skill refused`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
