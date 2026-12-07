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
