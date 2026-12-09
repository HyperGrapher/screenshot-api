'use client';

import { Badge } from '@repo/ui/components/badge';
import { Button } from '@repo/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@repo/ui/components/card';
import { Skeleton } from '@repo/ui/components/skeleton';
import { useQuery } from '@tanstack/react-query';
import { fmtDate, fmtMs, fmtNum } from '@/lib/format';
import { useTRPC } from '@/lib/trpc';

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card>
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      {hint && <CardContent className="text-muted-foreground text-xs">{hint}</CardContent>}
    </Card>
  );
}

export default function OverviewPage() {
  const trpc = useTRPC();
  const query = useQuery(trpc.overview.get.queryOptions());
  const { data, isLoading, error } = query;

  if (error)
    return (
      <div className="text-destructive flex items-center gap-3 text-sm" role="alert">
        <span>Could not load the overview.</span>
        <Button size="sm" variant="outline" onClick={() => query.refetch()}>
          Try again
        </Button>
      </div>
    );
  if (isLoading || !data) return <Skeleton className="h-64 w-full" />;

  const quota = data.plan?.quota ?? 0;
  const pct = quota > 0 ? Math.min(100, (data.usage.renders / quota) * 100) : 0;
  const max = Math.max(1, ...data.perDay.map((d) => d.total));

  return (
    <div className="grid gap-6">
      <h1 className="text-2xl font-semibold">Overview</h1>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Renders this period"
          value={`${fmtNum(data.usage.renders)} / ${fmtNum(quota)}`}
          hint={
            data.plan
              ? `${data.plan.plan} plan, resets ${fmtDate(data.plan.periodEnd)}`
              : 'No subscription'
          }
        />
        <Stat
          label="Cache hit rate (14d)"
          value={`${Math.round(data.stats.cacheHitRate * 100)}%`}
          hint={`${fmtNum(data.stats.total)} requests`}
        />
        <Stat
          label="Latency p50 (14d)"
          value={fmtMs(data.stats.p50)}
          hint="uncached renders, excludes async 202s"
        />
        <Stat
          label="Latency p95 (14d)"
          value={fmtMs(data.stats.p95)}
          hint="uncached renders, excludes async 202s"
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Quota</CardTitle>
          <CardDescription>{pct.toFixed(1)}% used</CardDescription>
        </CardHeader>
        <CardContent>
          <div
            className="bg-muted h-2 overflow-hidden rounded-full"
            role="progressbar"
            aria-valuenow={Math.round(pct)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className="bg-primary h-full" style={{ width: `${pct}%` }} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Requests per day</CardTitle>
          <CardDescription>
            Last 14 days. Red: responses with status 400 or more (rate limits and invalid requests
            included).
          </CardDescription>
        </CardHeader>
        <CardContent>
          {data.stats.total === 0 ? (
            <p className="text-muted-foreground text-sm">No requests yet. Try the playground.</p>
          ) : (
            <>
              <table className="sr-only">
                <caption>Requests per day</caption>
                <thead>
                  <tr>
                    <th>Day</th>
                    <th>Requests</th>
                    <th>Errors</th>
                  </tr>
                </thead>
                <tbody>
                  {data.perDay.map((d) => (
                    <tr key={d.day}>
                      <td>{d.day}</td>
                      <td>{d.total}</td>
                      <td>{d.errors}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="flex h-40 items-end gap-1.5" aria-hidden="true">
                {data.perDay.map((d) => (
                  <div
                    key={d.day}
                    className="group flex h-full max-w-14 flex-1 flex-col justify-end"
                    title={`${d.day}: ${d.total} requests, ${d.errors} errors`}
                  >
                    <div
                      className="bg-destructive/80"
                      style={{ height: `${(d.errors / max) * 100}%` }}
                    />
                    <div
                      className="bg-primary"
                      style={{ height: `${((d.total - d.errors) / max) * 100}%` }}
                    />
                  </div>
                ))}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent requests</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2">
          {data.recent.length === 0 && (
            <p className="text-muted-foreground text-sm">Nothing yet.</p>
          )}
          {data.recent.map((r) => (
            <div key={r.id} className="flex items-center justify-between gap-3 text-sm">
              <span className="truncate">{r.targetHost ?? r.source}</span>
              <span className="flex shrink-0 items-center gap-2">
                <Badge variant={r.status < 400 ? 'secondary' : 'destructive'}>{r.status}</Badge>
                {r.cacheHit && <Badge variant="outline">cache</Badge>}
                <span className="text-muted-foreground w-20 text-right tabular-nums">
                  {fmtMs(r.durationMs)}
                </span>
              </span>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
