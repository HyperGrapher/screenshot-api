'use client';

import { Badge } from '@repo/ui/components/badge';
import { Button } from '@repo/ui/components/button';
import { Input } from '@repo/ui/components/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@repo/ui/components/table';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { fmtBytes, fmtDate, fmtMs } from '@/lib/format';
import { useTRPC } from '@/lib/trpc';

const sel = 'border-input bg-background h-8 rounded-md border px-2 text-sm';

export default function RequestsPage() {
  const trpc = useTRPC();
  const [status, setStatus] = useState<'all' | 'ok' | 'error'>('all');
  const [cache, setCache] = useState<'all' | 'hit' | 'miss'>('all');
  const [engine, setEngine] = useState('');
  const [host, setHost] = useState('');
  // Keyset pagination: the stack of `before` cursors of pages already visited.
  const [cursors, setCursors] = useState<string[]>([]);
  const before = cursors.at(-1);

  const { data, isFetching } = useQuery({
    ...trpc.requests.list.queryOptions({
      status,
      cache,
      engine: engine || undefined,
      host: host || undefined,
      before,
    }),
    refetchInterval: before ? false : 10_000,
  });
  const reset = () => setCursors([]);

  return (
    <div className="grid gap-4">
      <h1 className="text-2xl font-semibold">Requests</h1>
      <div className="flex flex-wrap items-center gap-2">
        <select
          className={sel}
          aria-label="Status"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as typeof status);
            reset();
          }}
        >
          <option value="all">All statuses</option>
          <option value="ok">Success</option>
          <option value="error">Errors</option>
        </select>
        <select
          className={sel}
          aria-label="Cache"
          value={cache}
          onChange={(e) => {
            setCache(e.target.value as typeof cache);
            reset();
          }}
        >
          <option value="all">Hit or miss</option>
          <option value="hit">Cache hit</option>
          <option value="miss">Cache miss</option>
        </select>
        <select
          className={sel}
          aria-label="Engine"
          value={engine}
          onChange={(e) => {
            setEngine(e.target.value);
            reset();
          }}
        >
          <option value="">All engines</option>
          <option value="chromium">chromium</option>
          <option value="obscura">obscura</option>
        </select>
        <Input
          className="h-8 w-48"
          placeholder="Filter by host"
          aria-label="Host"
          value={host}
          onChange={(e) => {
            setHost(e.target.value);
            reset();
          }}
        />
        {isFetching && <span className="text-muted-foreground text-xs">updating…</span>}
      </div>

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Time</TableHead>
            <TableHead>Target</TableHead>
            <TableHead>Engine</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Duration</TableHead>
            <TableHead>Size</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {(data?.items ?? []).map((r) => (
            <TableRow key={r.id}>
              <TableCell className="whitespace-nowrap">{fmtDate(r.createdAt)}</TableCell>
              <TableCell>
                {r.targetHost ?? <span className="text-muted-foreground">{r.source}</span>}{' '}
                <span className="text-muted-foreground text-xs">{r.format}</span>
              </TableCell>
              <TableCell>{r.engine}</TableCell>
              <TableCell className="whitespace-nowrap">
                <Badge variant={r.status < 400 ? 'secondary' : 'destructive'}>{r.status}</Badge>{' '}
                {r.errorCode && <span className="text-xs">{r.errorCode}</span>}
                {r.cacheHit && <Badge variant="outline">cache</Badge>}
              </TableCell>
              <TableCell className="tabular-nums">{fmtMs(r.durationMs)}</TableCell>
              <TableCell className="tabular-nums">{fmtBytes(r.bytes)}</TableCell>
            </TableRow>
          ))}
          {data && data.items.length === 0 && (
            <TableRow>
              <TableCell colSpan={6} className="text-muted-foreground text-center">
                No requests match.
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>

      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={cursors.length === 0}
          onClick={() => setCursors((c) => c.slice(0, -1))}
        >
          Newer
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={!data?.nextBefore}
          onClick={() => data?.nextBefore && setCursors((c) => [...c, data.nextBefore as string])}
        >
          Older
        </Button>
      </div>
    </div>
  );
}
