-- name: GetAPIKeyByAccessKey :one
SELECT id, user_id, access_key, secret_key_enc, revoked_at
FROM api_keys
WHERE access_key = $1;

-- name: GetUserPlan :one
SELECT p.rate_per_minute, p.monthly_quota, p.max_concurrency, s.period_start, s.period_end
FROM subscriptions s
JOIN plans p ON p.id = s.plan_id
WHERE s.user_id = $1;

-- name: GetUsageRenders :one
SELECT COALESCE(
  (SELECT renders FROM usage_counters WHERE user_id = $1 AND period_start = $2), 0
)::int AS renders;

-- name: AddUsage :exec
INSERT INTO usage_counters (user_id, period_start, renders, cache_hits, failures)
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (user_id, period_start) DO UPDATE SET
  renders = usage_counters.renders + EXCLUDED.renders,
  cache_hits = usage_counters.cache_hits + EXCLUDED.cache_hits,
  failures = usage_counters.failures + EXCLUDED.failures;
