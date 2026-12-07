// Minimal path-style S3 stub for docker-less end-to-end runs: PUT/HEAD/GET object only (no auth, no
// bucket API). Real MinIO/R2 is still the reference; see docs/HANDOFF.md. Usage: node scripts/fake-s3.mjs
import { createServer } from 'node:http';

const objects = new Map();
const xml404 =
  '<?xml version="1.0"?><Error><Code>NoSuchKey</Code><Message>missing</Message></Error>';
function decodeAwsChunked(buf) {
  const out = [];
  let i = 0;
  while (i < buf.length) {
    const nl = buf.indexOf('\r\n', i);
    const size = parseInt(buf.subarray(i, nl).toString().split(';')[0], 16);
    if (!size) break;
    out.push(buf.subarray(nl + 2, nl + 2 + size));
    i = nl + 2 + size + 2;
  }
  return Buffer.concat(out);
}
createServer(async (req, res) => {
  const key = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (req.method === 'PUT') {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body = Buffer.concat(chunks);
    const decodedLen = req.headers['x-amz-decoded-content-length'];
    if (decodedLen || String(req.headers['content-encoding'] ?? '').includes('aws-chunked'))
      body = decodeAwsChunked(body);
    const meta = Object.fromEntries(
      Object.entries(req.headers).filter(([k]) => k.startsWith('x-amz-meta-')),
    );
    objects.set(key, {
      body,
      type: req.headers['content-type'] ?? 'application/octet-stream',
      meta,
      at: new Date(),
    });
    console.warn('PUT', key, body.length, JSON.stringify(meta));
    res.writeHead(200, { ETag: '"stub"' });
    return res.end();
  }
  const o = objects.get(key);
  if (!o) {
    res.writeHead(404, { 'Content-Type': 'application/xml' });
    return res.end(req.method === 'HEAD' ? undefined : xml404);
  }
  res.writeHead(200, {
    'Content-Type': o.type,
    'Content-Length': o.body.length,
    'Last-Modified': o.at.toUTCString(),
    ETag: '"stub"',
    ...o.meta,
  });
  console.warn(req.method, key);
  res.end(req.method === 'HEAD' ? undefined : o.body);
}).listen(9000, '127.0.0.1', () => console.warn('fake s3 on 9000'));
