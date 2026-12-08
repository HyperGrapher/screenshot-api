/**
 * The subscription period containing `now`, derived from the stored one by whole calendar months
 * (UTC) anchored on the stored start. Nothing rolls the stored columns over, so they are only the
 * anchor. apps/api/internal/auth/period.go does the same; both pass testdata/period-cases.json.
 */
function addMonths(t: Date, n: number): Date {
  const firstOfTarget = new Date(
    Date.UTC(
      t.getUTCFullYear(),
      t.getUTCMonth() + n,
      1,
      t.getUTCHours(),
      t.getUTCMinutes(),
      t.getUTCSeconds(),
      t.getUTCMilliseconds(),
    ),
  );
  const lastDay = new Date(
    Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth() + 1, 0),
  ).getUTCDate();
  firstOfTarget.setUTCDate(Math.min(t.getUTCDate(), lastDay));
  return firstOfTarget;
}

export function currentPeriod(
  start: Date,
  end: Date,
  now: Date = new Date(),
): { start: Date; end: Date } {
  if (now < start) return { start, end };
  for (let n = 0; n < 1200; n++) {
    const s = addMonths(start, n);
    const e = addMonths(start, n + 1);
    if (now >= s && now < e) return { start: s, end: e };
  }
  return { start, end };
}
