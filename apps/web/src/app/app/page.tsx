'use client';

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
import { RecentRequests } from './_components/recent-requests';
import { RequestsChart } from './_components/requests-chart';
import { Stat } from './_components/stat-card';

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
  const _max = Math.max(1, ...data.perDay.map((d) => d.total));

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

      <RequestsChart perDay={data.perDay} total={data.stats.total} />

      <RecentRequests recent={data.recent} />
    </div>
  );
}
