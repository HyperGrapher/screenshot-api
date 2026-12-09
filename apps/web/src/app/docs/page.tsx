import { CROSS_FIELD_RULES, ERROR_STATUS, RenderOptionsObject } from '@repo/schema';
import Link from 'next/link';
import { z } from 'zod';

export const metadata = { title: 'Docs · Screenshot API' };

type Prop = {
  type?: string | string[];
  enum?: unknown[];
  default?: unknown;
  description?: string;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  items?: { type?: string };
};

// Generated from the same Zod schema the API validates with, so this page cannot drift.
const schema = z.toJSONSchema(RenderOptionsObject, { io: 'input', target: 'draft-2020-12' }) as {
  properties: Record<string, Prop>;
};

const typeOf = (p: Prop) =>
  p.enum
    ? p.enum.map((v) => JSON.stringify(v)).join(' | ')
    : `${Array.isArray(p.type) ? p.type.join(' | ') : (p.type ?? 'object')}${p.items?.type ? `<${p.items.type}>` : ''}`;
const rangeOf = (p: Prop) =>
  [
    p.minimum != null && `min ${p.minimum}`,
    p.maximum != null && `max ${p.maximum}`,
    p.maxLength != null && `≤ ${p.maxLength} chars`,
  ]
    .filter(Boolean)
    .join(', ');

const API = process.env.PUBLIC_API_URL ?? 'http://localhost:8080';

export default function DocsPage() {
  return (
    <main className="mx-auto grid max-w-4xl gap-10 px-6 py-12">
      <header className="grid gap-2">
        <Link href="/" className="text-muted-foreground text-sm hover:underline">
          ← Screenshot API
        </Link>
        <h1 className="text-3xl font-semibold">API reference</h1>
        <p className="text-muted-foreground">
          Render a URL, HTML or Markdown as a PNG, JPEG, WebP or PDF.
        </p>
      </header>

      <section className="grid gap-3">
        <h2 className="text-xl font-semibold">Quick start</h2>
        <pre className="bg-muted overflow-auto rounded-md p-4 text-sm">{`curl -G '${API}/v1/take' \\
  -H 'X-Access-Key: YOUR_ACCESS_KEY' \\
  --data-urlencode 'url=https://example.com' \\
  -o screenshot.png`}</pre>
        <p className="text-sm">
          <code>GET /v1/take</code> takes options as query parameters; <code>POST /v1/take</code>{' '}
          takes the same options as JSON. Identical requests share one render and come back with{' '}
          <code>X-Cache: HIT</code>.
        </p>
      </section>

      <section className="grid gap-3">
        <h2 className="text-xl font-semibold">Authentication</h2>
        <p className="text-sm">
          Send your access key in the <code>X-Access-Key</code> header from your server. The key in
          a query string is only accepted inside a signed URL, and only on <code>GET /v1/take</code>
          ; <code>POST /v1/take</code>, <code>/v1/jobs/{'{id}'}</code> and <code>/v1/usage</code>{' '}
          need the header. To share a link without sharing the key, sign it: add{' '}
          <code>access_key</code> and an optional <code>expires</code> (unix seconds), then set{' '}
          <code>signature</code> to the hex HMAC-SHA256 of the canonical query using your secret.
          The canonical query is every parameter except <code>signature</code>, percent-encoded (RFC
          3986), sorted by key then value and joined with <code>&amp;</code>. The playground
          generates signed URLs for you.
        </p>
      </section>

      <section className="grid gap-3">
        <h2 className="text-xl font-semibold">Options</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b">
                <th className="py-2 pr-4">Name</th>
                <th className="py-2 pr-4">Type</th>
                <th className="py-2 pr-4">Default</th>
                <th className="py-2">Notes</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(schema.properties).map(([name, p]) => (
                <tr key={name} className="border-b align-top">
                  <td className="py-2 pr-4 font-mono">{name}</td>
                  <td className="py-2 pr-4 font-mono text-xs">{typeOf(p)}</td>
                  <td className="py-2 pr-4 font-mono text-xs">
                    {p.default === undefined ? '' : JSON.stringify(p.default)}
                  </td>
                  <td className="py-2 text-xs">
                    {[p.description, rangeOf(p)].filter(Boolean).join(' · ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <h3 className="font-medium">Rules across options</h3>
        <ul className="list-disc pl-6 text-sm">
          {CROSS_FIELD_RULES.map((r) => (
            <li key={r.message}>{r.message}</li>
          ))}
        </ul>
      </section>

      <section className="grid gap-3">
        <h2 className="text-xl font-semibold">Response types</h2>
        <p className="text-sm">
          <code>response_type=binary</code> (default) streams the file. <code>json</code> returns{' '}
          <code>{'{url, expires_at, content_type, size, cache_hit}'}</code> with a presigned
          download URL, and <code>redirect</code> answers <code>302</code> to that URL. With{' '}
          <code>storage=&lt;target id&gt;</code> the render is also copied into your own S3 or R2
          bucket (set <code>storage_path</code> to choose the object key); the response then
          includes <code>stored</code> (bucket and key).
        </p>
      </section>

      <section className="grid gap-3">
        <h2 className="text-xl font-semibold">Job status and usage</h2>
        <p className="text-sm">
          <code>GET /v1/jobs/{'{id}'}</code> returns <code>{'{job_id, status, created_at}'}</code>{' '}
          where status is <code>queued</code>, <code>running</code>, <code>succeeded</code> (with{' '}
          <code>result.url</code>) or <code>failed</code> (with <code>error.code</code> and{' '}
          <code>error.message</code>). <code>GET /v1/usage</code> returns{' '}
          <code>{'{period, limits, usage}'}</code>: the billing period, your plan limits, and
          renders, cache hits, failures and remaining quota. Both take the same{' '}
          <code>X-Access-Key</code> header.
        </p>
      </section>

      <section className="grid gap-3">
        <h2 className="text-xl font-semibold">Async jobs and webhooks</h2>
        <p className="text-sm">
          With <code>async=true</code> the API answers <code>202</code> and a job id; poll{' '}
          <code>GET /v1/jobs/{'{id}'}</code> or set <code>webhook_url</code>. Deliveries carry{' '}
          <code>X-Signature: t=&lt;unix&gt;,v1=&lt;hmac&gt;</code> where the HMAC-SHA256 (keyed with
          your secret) covers <code>t + "." + body</code>. Failed deliveries retry after 1 min, 5
          min, 30 min and 2 h.
        </p>
        <p className="text-sm">The JSON body of a delivery:</p>
        <pre className="bg-muted overflow-auto rounded-md p-3 text-xs">
          {`{
  "event": "job.completed",        // or "job.failed"
  "job_id": "…",
  "status": "succeeded",           // or "failed"
  "status_url": "/v1/jobs/…",
  "finished_at": "2026-01-01T00:00:00Z",
  "result": { "url": "…", "expires_at": "…" },   // on success
  "error": { "code": "…", "message": "…" }       // on failure
}`}
        </pre>
      </section>

      <section className="grid gap-3">
        <h2 className="text-xl font-semibold">Errors</h2>
        <p className="text-sm">
          Errors are JSON: <code>{'{"error":{"code","message","request_id"}}'}</code>.
        </p>
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b">
              <th className="py-2 pr-4">Code</th>
              <th className="py-2">HTTP status</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(ERROR_STATUS).map(([code, status]) => (
              <tr key={code} className="border-b">
                <td className="py-1.5 pr-4 font-mono">{code}</td>
                <td className="py-1.5">{String(status)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}
