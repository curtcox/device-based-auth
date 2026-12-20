#!/usr/bin/env node
// `node scripts/awake.mjs COMMAND [ARGS…]`: run a long check without the machine sleeping under it
// (docs/ops/build-guards.md, problem 7; ^checks-awake). On macOS `caffeinate -i` holds off idle sleep
// while this process lives; on Linux `systemd-inhibit` does, where it exists. A sleep can still
// happen (a closed lid), so the wall clock is compared with the monotonic clock, which stops during
// sleep, and any sleep is reported at the end: timeouts that fired after it may be false.
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Milliseconds the machine slept between two readings of (wall clock, monotonic clock). */
export const sleptMs = (wallStart, monoStart, wallNow, monoNow) => Math.max(0, Math.round((wallNow - wallStart) - (monoNow - monoStart)));

const has = command => spawnSync('sh', ['-c', `command -v ${command}`], { stdio: 'ignore' }).status === 0;

/** The inhibitor to start for this platform, or null (CI machines do not sleep). */
export function inhibitor({ platform = process.platform, env = process.env, pid = process.pid, available = has } = {}) {
  if (env.CI) return null;
  if (platform === 'darwin' && available('caffeinate')) return ['caffeinate', ['-i', '-w', String(pid)]];
  if (platform === 'linux' && available('systemd-inhibit')) return ['systemd-inhibit', ['--what=idle:sleep', '--why=DBA checks', 'sh', '-c', `while kill -0 ${pid} 2>/dev/null; do sleep 5; done`]];
  return null;
}

async function main([command, ...args]) {
  if (!command) { console.error('Usage: node scripts/awake.mjs COMMAND [ARGS…]'); return 2; }
  const hold = inhibitor();
  const keeper = hold ? spawn(hold[0], hold[1], { stdio: 'ignore' }) : null;
  keeper?.on('error', () => {});
  const wall = Date.now(); const mono = performance.now();
  let slept = 0; let lastWall = wall; let lastMono = mono; let firstSleep = null;
  const watch = setInterval(() => {
    const nowWall = Date.now(); const nowMono = performance.now();
    const gap = sleptMs(lastWall, lastMono, nowWall, nowMono);
    if (gap > 5000) { slept += gap; firstSleep ??= new Date(lastWall); }
    lastWall = nowWall; lastMono = nowMono;
  }, 2000);
  const child = spawn(command, args, { stdio: 'inherit' });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  const code = await new Promise(resolve => {
    child.on('error', error => { console.error(`awake: ${error.message}`); resolve(127); });
    child.on('exit', (status, signal) => resolve(status ?? (signal ? 1 : 0)));
  });
  clearInterval(watch);
  keeper?.kill();
  if (slept) console.error(`\nawake: the machine slept for ${Math.round(slept / 1000)} s during this run, from ${firstSleep.toTimeString().slice(0, 8)}; timeouts and failures after that may be false. Run it again.`);
  return code;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
