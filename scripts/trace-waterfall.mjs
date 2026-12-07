// Renders one trace as an HTML waterfall from the console span output of the API and the worker.
//   OTEL_TRACES_EXPORTER=console   (set for both processes; spans go to stderr)
//   node scripts/trace-waterfall.mjs <trace_id> api.err worker.err > trace.html
import { readFileSync } from 'node:fs';

const [traceId, ...files] = process.argv.slice(2);
if (!traceId || files.length === 0) {
  process.stderr.write('usage: trace-waterfall.mjs <trace_id> <span-log>...\n');
  process.exit(2);
}

const spans = [];
for (const f of files) {
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    if (!line.startsWith('{') || !line.includes(traceId)) continue;
    let j;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    if (j.Name) {
      // Go stdouttrace
      if (j.SpanContext?.TraceID !== traceId) continue;
      const svc = j.Resource?.['service.name'] ?? 'screenshot-api';
      spans.push({
        service: svc,
        spanId: j.SpanContext.SpanID,
        parentSpanId: j.Parent?.SpanID && !/^0+$/.test(j.Parent.SpanID) ? j.Parent.SpanID : null,
        name: j.Name,
        startMs: Date.parse(j.StartTime),
        endMs: Date.parse(j.EndTime),
      });
    } else if (j.traceId === traceId) {
      spans.push(j);
    }
  }
}
if (spans.length === 0) {
  process.stderr.write(`no spans for trace ${traceId}\n`);
  process.exit(1);
}

// Depth-first by parent so children sit under their parent, siblings by start time.
const byParent = new Map();
for (const s of spans) {
  const k = spans.some((p) => p.spanId === s.parentSpanId) ? s.parentSpanId : null;
  byParent.set(k, [...(byParent.get(k) ?? []), s]);
}
const rows = [];
const walk = (parent, depth) => {
  for (const s of (byParent.get(parent) ?? []).sort((a, b) => a.startMs - b.startMs)) {
    rows.push({ ...s, depth });
    walk(s.spanId, depth + 1);
  }
};
walk(null, 0);

const t0 = Math.min(...spans.map((s) => s.startMs));
const total = Math.max(...spans.map((s) => s.endMs)) - t0;
const colors = { 'screenshot-api': '#2563eb', 'screenshot-worker': '#059669' };
const esc = (s) =>
  String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const bar = (s) => {
  const left = ((s.startMs - t0) / total) * 100;
  const width = Math.max(0.4, ((s.endMs - s.startMs) / total) * 100);
  return `<div class="bar" style="left:${left}%;width:${width}%;background:${colors[s.service] ?? '#6b7280'}"></div>`;
};

process.stdout.write(`<!doctype html><meta charset="utf-8"><title>Trace ${traceId}</title>
<style>
body{font:13px system-ui,sans-serif;margin:24px;color:#111;width:1100px}
h1{font-size:16px;margin:0 0 4px} .sub{color:#555;margin-bottom:16px}
.row{display:grid;grid-template-columns:300px 1fr 70px;align-items:center;height:24px;border-top:1px solid #eee}
.name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.svc{color:#888;font-size:11px;margin-left:6px}
.track{position:relative;height:14px;background:#f4f4f5;border-radius:2px;margin:0 12px}
.bar{position:absolute;top:0;height:14px;border-radius:2px}
.ms{text-align:right;font-variant-numeric:tabular-nums}
.legend span{display:inline-block;width:10px;height:10px;border-radius:2px;margin:0 4px 0 12px}
</style>
<h1>Trace ${esc(traceId)}</h1>
<div class="sub">${spans.length} spans, ${Math.round(total)} ms end to end
<span class="legend"><span style="background:${colors['screenshot-api']}"></span>api<span style="background:${colors['screenshot-worker']}"></span>worker</span></div>
${rows
  .map(
    (s) =>
      `<div class="row"><div class="name" style="padding-left:${s.depth * 14}px">${esc(s.name)}<span class="svc">${esc(s.service.replace('screenshot-', ''))}</span></div><div class="track">${bar(s)}</div><div class="ms">${Math.round(s.endMs - s.startMs)} ms</div></div>`,
  )
  .join('\n')}
`);
