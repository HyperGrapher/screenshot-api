export const fmtNum = (n: number) => new Intl.NumberFormat('en').format(n);
export const fmtBytes = (n: number | null | undefined) =>
  n == null
    ? '–'
    : n < 1024
      ? `${n} B`
      : n < 1048576
        ? `${(n / 1024).toFixed(1)} KB`
        : `${(n / 1048576).toFixed(1)} MB`;
export const fmtDate = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' }) : '–';
export const fmtMs = (n: number | null | undefined) => (n == null ? '–' : `${Math.round(n)} ms`);

export interface DayRow {
  day: string;
  total: number;
  errors: number;
}

/** `days` UTC days ending at `today`, with zeros for days that had no requests. */
export function fillDays(rows: DayRow[], days: number, today: Date = new Date()): DayRow[] {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const out: DayRow[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(
      Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i),
    );
    const day = d.toISOString().slice(0, 10);
    out.push(byDay.get(day) ?? { day, total: 0, errors: 0 });
  }
  return out;
}
