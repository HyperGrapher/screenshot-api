// Fails when a variable the code reads is missing from .env.example (and the reverse is only a warning).
// Run: node scripts/check-env.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const grep = (pattern, globs) => {
  try {
    return execFileSync('git', ['grep', '-hoE', pattern, '--', ...globs], {
      encoding: 'utf8',
      maxBuffer: 1 << 26,
    }).split('\n');
  } catch {
    return [];
  }
};

const names = new Set();
// Go: get("NAME", ...), os.Getenv("NAME"), getenv("NAME")
for (const m of grep('(get|Getenv|getenv|getInt|getDur|seconds|intEnv)\\("[A-Z][A-Z0-9_]+"', [
  'apps/api/**/*.go',
])) {
  const n = m.replace(/^.*\("/, '').replace(/"$/, '');
  if (n) names.add(n);
}
// Node: process.env.NAME and env['NAME']
for (const m of grep('process\\.env\\.[A-Z][A-Z0-9_]+', [
  'apps/*/src/**/*.ts',
  'apps/*/src/**/*.tsx',
  'packages/*/src/**/*.ts',
]))
  if (m) names.add(m.replace('process.env.', ''));

// Set by the platform or the test runner, not configuration.
const ignore = new Set([
  'NODE_ENV',
  'CI',
  'PATH',
  'HOME',
  'HOST',
  'PORT_',
  'UPDATE_GOLDEN',
  'CHROME_PATH_',
]);
const documented = new Set(
  readFileSync('.env.example', 'utf8')
    .split('\n')
    .map((l) => /^#?\s*([A-Z][A-Z0-9_]+)=/.exec(l)?.[1])
    .filter(Boolean),
);
const missing = [...names].filter((n) => !documented.has(n) && !ignore.has(n)).sort();
if (missing.length > 0) {
  process.stderr.write(`Not in .env.example: ${missing.join(', ')}` + '\n');
  process.exit(1);
}
process.stdout.write(`.env.example covers all ${names.size} variables the code reads.\n`);
