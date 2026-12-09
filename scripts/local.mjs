// `pnpm local`: runs the Go API, the worker and the dashboard together with prefixed logs. Ctrl+C stops all.
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const say = (s) => process.stdout.write(`${s}\n`);

const root = fileURLToPath(new URL('..', import.meta.url));
// Build the API first and run the binary: killing `go run` would leave the compiled child behind.
const apiBin = `${root}apps/api/tmp/api${process.platform === 'win32' ? '.exe' : ''}`;
execFileSync('go', ['build', '-o', apiBin, './cmd/api'], {
  cwd: `${root}apps/api`,
  stdio: 'inherit',
});
const children = [
  ['api   ', apiBin, [], `${root}apps/api`],
  ['worker', 'pnpm', ['--filter', '@repo/worker', 'start'], root],
  ['web   ', 'pnpm', ['--filter', '@repo/web', 'dev'], root],
].map(([name, cmd, args, cwd]) => {
  const child = spawn(cmd, args, {
    cwd,
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const out = (stream) => {
    let buf = '';
    stream.on('data', (d) => {
      buf += d;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const l of lines) say(`[${name}] ${l}`);
    });
  };
  out(child.stdout);
  out(child.stderr);
  child.on('exit', (code) => {
    say(`[${name}] exited (${code})`);
    stop();
  });
  return child;
});

let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  for (const c of children) {
    if (process.platform === 'win32' && c.pid)
      spawn('taskkill', ['/pid', String(c.pid), '/T', '/F']);
    else c.kill('SIGTERM');
  }
  setTimeout(() => process.exit(0), 1500);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
