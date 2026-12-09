import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@repo/ui/components/card';

interface Day {
  day: string;
  total: number;
  errors: number;
}

export function RequestsChart({ perDay, total }: { perDay: Day[]; total: number }) {
  const max = Math.max(1, ...perDay.map((d) => d.total));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Requests per day</CardTitle>
        <CardDescription>
          Last 14 days. Red: responses with status 400 or more (rate limits and invalid requests
          included).
        </CardDescription>
      </CardHeader>
      <CardContent>
        {total === 0 ? (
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
                {perDay.map((d) => (
                  <tr key={d.day}>
                    <td>{d.day}</td>
                    <td>{d.total}</td>
                    <td>{d.errors}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex h-40 items-end gap-1.5" aria-hidden="true">
              {perDay.map((d) => (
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
  );
}
