'use client';

import { Badge } from '@repo/ui/components/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/card';
import { useQuery } from '@tanstack/react-query';
import { QueryState } from '@/components/query-state';
import { fmtDate } from '@/lib/format';
import { jobsRefetchInterval } from '@/lib/jobs';
import { useTRPC } from '@/lib/trpc';

const tone = (s: string) =>
  s === 'done' ? 'secondary' : s === 'failed' ? 'destructive' : 'outline';

export default function JobsPage() {
  const trpc = useTRPC();
  const query = useQuery({
    ...trpc.jobs.list.queryOptions(),
    refetchInterval: (q) => jobsRefetchInterval(q.state.data),
  });
  const data = query.data;
  return (
    <div className="grid gap-4">
      <h1 className="text-2xl font-semibold">Jobs & webhooks</h1>
      <QueryState
        query={query}
        isEmpty={data?.length === 0}
        empty={
          <>
            No async jobs yet. Add <code>async=true</code> (and optionally <code>webhook_url</code>)
            to a POST /v1/take request.
          </>
        }
      >
        {(data ?? []).map((j) => (
          <Card key={j.id}>
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-mono">{j.id}</span>
                <Badge variant={tone(j.status)}>{j.status}</Badge>
                {j.errorCode && <span>{j.errorCode}</span>}
                <span className="text-muted-foreground ml-auto font-normal">
                  {fmtDate(j.createdAt)}
                </span>
              </CardTitle>
            </CardHeader>
            {j.webhookUrl && (
              <CardContent className="grid gap-1 text-sm">
                <div className="text-muted-foreground truncate">Webhook: {j.webhookUrl}</div>
                {j.deliveries.length === 0 && (
                  <div className="text-muted-foreground">No delivery attempts yet.</div>
                )}
                {j.deliveries.map((d) => (
                  <div key={d.id} className="flex flex-wrap items-center gap-2">
                    <span>#{d.attempt}</span>
                    <Badge
                      variant={d.statusCode && d.statusCode < 300 ? 'secondary' : 'destructive'}
                    >
                      {d.statusCode ?? 'error'}
                    </Badge>
                    {d.responseMs != null && (
                      <span className="tabular-nums">{d.responseMs} ms</span>
                    )}
                    {d.error && <span className="text-destructive">{d.error}</span>}
                    {d.nextAttemptAt && (
                      <span className="text-muted-foreground">
                        retry {fmtDate(d.nextAttemptAt)}
                      </span>
                    )}
                  </div>
                ))}
              </CardContent>
            )}
          </Card>
        ))}
      </QueryState>
    </div>
  );
}
