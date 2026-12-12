import { Badge } from '@repo/ui/components/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/card';
import { fmtMs } from '@/lib/format';

interface Row {
  id: string;
  targetHost: string | null;
  source: string;
  status: number;
  cacheHit: boolean;
  durationMs: number | null;
}

export function RecentRequests({ recent }: { recent: Row[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent requests</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2">
        {recent.length === 0 && <p className="text-muted-foreground text-sm">Nothing yet.</p>}
        {recent.map((r) => (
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
  );
}
