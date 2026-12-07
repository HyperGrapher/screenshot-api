# 0006: Observability

Status: accepted

## Context

One request crosses the API, an in-process JetStream queue, the worker's browser and object storage.
The goal is one trace that shows where the time went, without running our own backend.

## Decision

- OpenTelemetry SDKs in Go and Node, exporting OTLP/HTTP to any backend (Grafana Cloud free tier
  for the demo). Configuration uses the standard `OTEL_*` variables; with none set, everything is a
  no-op. `OTEL_TRACES_EXPORTER=console` writes JSON-lines spans to stderr for local work.
- Trace context travels in W3C `traceparent`: the API's server span → NATS message headers (so the
  dispatcher's `queue.wait` and `worker.dispatch` spans join the request's trace) → the HTTP call to
  the worker → the worker's `worker.render` span.
- The API sets `X-Trace-Id` on every response; log lines carry `trace_id`.
- Worker step spans (`browser.setup`, `navigate`, `prepare`, `capture`, `upload`) are built from the
  durations the capture pipeline already measures and laid end to end, because the pipeline is
  sequential. `browser.setup` is the remainder of the total after the named steps. This avoids
  threading spans through the capture code; the cost is that finer steps (blocking, encode) are not
  separate spans yet.
- Metrics: request count and latency, cache lookups, renders by engine and outcome, queue wait (API);
  render and step durations (worker). Names and a dashboard are in `infra/grafana/`.

## Consequences

- Tracing is unverified against a real backend: it is verified with the console exporter and unit
  tests that check parent/trace ids across the queue and the worker.
- Sampling is the SDK default (always on); revisit if volume ever matters.
