// `pnpm check:setup`: checks the local setup (env, Chrome, R2) before you start the stack.
import { existsSync } from 'node:fs';
import {
  DeleteObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { chromium } from 'playwright-core';
import { loadConfig } from './config';

const say = (s: string) => process.stdout.write(`${s}\n`);

let failed = false;
const ok = (msg: string) => say(`  ok    ${msg}`);
const bad = (msg: string) => {
  failed = true;
  say(`  FAIL  ${msg}`);
};

async function check(name: string, fn: () => Promise<string | undefined>) {
  try {
    const note = await fn();
    ok(note ? `${name} (${note})` : name);
  } catch (e) {
    bad(`${name}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

say('Checking local setup\n');

const key = Buffer.from(process.env.ENCRYPTION_KEY ?? '', 'base64');
if (key.length === 32) ok('ENCRYPTION_KEY is 32 bytes, base64');
else
  bad(
    "ENCRYPTION_KEY must be 32 random bytes, base64 (node -e \"say(require('crypto').randomBytes(32).toString('base64'))\")",
  );

for (const name of ['DATABASE_URL', 'WORKER_TOKEN', 'R2_ENDPOINT', 'R2_BUCKET']) {
  if (process.env[name]) ok(`${name} is set`);
  else bad(`${name} is not set`);
}
if (
  process.env.R2_ENDPOINT &&
  !/^https:\/\/[^/]+\.r2\.cloudflarestorage\.com\/?$/.test(process.env.R2_ENDPOINT)
) {
  bad(
    'R2_ENDPOINT should look like https://<account-id>.r2.cloudflarestorage.com (no bucket name in it)',
  );
}

let config: ReturnType<typeof loadConfig> | undefined;
try {
  config = loadConfig();
} catch (e) {
  bad(e instanceof Error ? e.message : String(e));
}

if (config) {
  const { chromePath, storage } = config;
  if (existsSync(chromePath)) {
    await check('Chrome launches', async () => {
      const browser = await chromium.launch({ executablePath: chromePath, headless: true });
      const version = browser.version();
      await browser.close();
      return version;
    });
  } else {
    bad(`CHROME_PATH does not exist: ${chromePath}`);
  }

  const s3 = new S3Client({
    endpoint: storage.endpoint,
    region: storage.region,
    forcePathStyle: true,
    credentials: { accessKeyId: storage.accessKeyId, secretAccessKey: storage.secretAccessKey },
  });
  const Key = `doctor/${Date.now()}.txt`;
  await check('R2: write, read metadata, delete', async () => {
    await s3.send(
      new PutObjectCommand({ Bucket: storage.bucket, Key, Body: 'ok', Metadata: { ttl: '60' } }),
    );
    const head = await s3.send(new HeadObjectCommand({ Bucket: storage.bucket, Key }));
    await s3.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key }));
    if (head.Metadata?.ttl !== '60') throw new Error('object metadata was not preserved');
    return storage.bucket;
  });
}

say(failed ? '\nFix the FAIL lines above, then run again.' : '\nAll good.');
process.exit(failed ? 1 : 0);
