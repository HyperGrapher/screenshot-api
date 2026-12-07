# Grafana dashboard

`dashboard.json` charts the metrics both services export over OTLP: request rate and latency, cache
hit ratio, renders by engine and outcome, queue wait, worker step durations and the 5xx ratio.

1. Point both services at an OTLP endpoint (a free Grafana Cloud stack works):
   `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS` (see `.env.example`).
   Traces land in Tempo, metrics in Mimir/Prometheus.
2. In Grafana: Dashboards → New → Import → upload `dashboard.json`, pick the Prometheus data source.

Metric names are the OTLP names with dots turned into underscores and the unit appended
(`screenshot.request.duration` in ms becomes `screenshot_request_duration_milliseconds_bucket`).
Backends differ slightly in how they translate names; if a panel is empty, check the metric
browser for the exact spelling. This dashboard has not been loaded into a live Grafana yet.
