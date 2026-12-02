// Desktop Extension (.mcpb) launcher for `dba mcp` (STATUS B17 VX9, AN4 §7.2).
import { spawn } from 'node:child_process';

const site = (process.env.DBA_MCP_SITE || 'dba').trim() || 'dba';
const profile = (process.env.DBA_PROFILE || 'default').trim() || 'default';
if (!/^[A-Za-z0-9._-]{1,64}$/.test(profile)) {
  process.stderr.write('dba-mcpb: invalid DBA_PROFILE name\n');
  process.exit(1);
}
const bin = process.env.DBA_BIN || 'dba';
const child = spawn(bin, ['--profile', profile, 'mcp', '--site', site], { stdio: 'inherit', shell: false });
child.on('error', error => {
  const hint = error.code === 'ENOENT' ? ' Install it with: npm install -g @devicebasedauth/cli' : '';
  process.stderr.write(`dba-mcpb: could not run ${bin}: ${error.message}.${hint}\n`);
  process.exit(1);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => { process.exit(signal ? 1 : (code ?? 0)); });
