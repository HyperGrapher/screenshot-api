import { Badge } from '@repo/ui/components/badge';
import type { inferRouterOutputs } from '@trpc/server';
import { fmtBytes } from '@/lib/format';
import type { AppRouter } from '@/server/routers/_app';

export type Result = inferRouterOutputs<AppRouter>['playground']['render'];

export function Preview({ r }: { r: Result | undefined }) {
  if (!r) return <p className="text-muted-foreground text-sm">Nothing rendered yet.</p>;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge variant={r.ok ? 'secondary' : 'destructive'}>{r.status}</Badge>
        <span className="tabular-nums">{r.elapsedMs} ms</span>
        {r.ok && <span>{fmtBytes(r.bytes)}</span>}
        {r.cache && <Badge variant="outline">cache {r.cache}</Badge>}
        {r.requestId && <span className="text-muted-foreground font-mono">{r.requestId}</span>}
      </div>
      {r.url && r.contentType.startsWith('image/') && (
        // biome-ignore lint/performance/noImgElement: presigned URL preview
        <img
          src={r.url}
          alt="Rendered screenshot"
          className="max-h-[70vh] w-full rounded-md border object-contain object-top"
        />
      )}
      {r.url && r.contentType === 'application/pdf' && (
        <iframe title="PDF preview" src={r.url} className="h-[70vh] w-full rounded-md border" />
      )}
      {r.url && (
        <a href={r.url} target="_blank" rel="noreferrer" className="text-xs underline">
          Open the render
        </a>
      )}
      {r.error != null && (
        <pre className="bg-muted max-h-96 overflow-auto rounded-md p-3 text-xs">
          {JSON.stringify(r.error, null, 2)}
        </pre>
      )}
    </div>
  );
}
