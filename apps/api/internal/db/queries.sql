-- name: GetAPIKeyByAccessKey :one
SELECT id, user_id, access_key, secret_key_enc, revoked_at
FROM api_keys
WHERE access_key = $1;

-- name: GetUserPlan :one
SELECT p.rate_per_minute, p.monthly_quota, p.max_concurrency, s.period_start, s.period_end
FROM subscriptions s
JOIN plans p ON p.id = s.plan_id
WHERE s.user_id = $1;

-- name: GetUsage :one
SELECT COALESCE(SUM(renders), 0)::int AS renders,
       COALESCE(SUM(cache_hits), 0)::int AS cache_hits,
       COALESCE(SUM(failures), 0)::int AS failures
FROM usage_counters
WHERE user_id = $1 AND period_start = $2;

-- name: AddUsage :exec
INSERT INTO usage_counters (user_id, period_start, renders, cache_hits, failures)
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (user_id, period_start) DO UPDATE SET
  renders = usage_counters.renders + EXCLUDED.renders,
  cache_hits = usage_counters.cache_hits + EXCLUDED.cache_hits,
  failures = usage_counters.failures + EXCLUDED.failures;

-- name: GetAPIKeyByID :one
SELECT id, user_id, access_key, secret_key_enc, revoked_at
FROM api_keys
WHERE id = $1;

-- name: InsertJob :one
INSERT INTO jobs (user_id, api_key_id, status, options, webhook_url)
VALUES ($1, $2, 'queued', $3::text::jsonb, $4)
RETURNING id, created_at;

-- name: UpdateJob :exec
UPDATE jobs
SET status = $2,
    result_key = COALESCE(NULLIF($3, ''), result_key),
    error_code = COALESCE(NULLIF($4, ''), error_code),
    finished_at = CASE WHEN $2 IN ('succeeded', 'failed') THEN now() ELSE finished_at END
WHERE id = $1;

-- name: GetJob :one
SELECT id, user_id, api_key_id, status, options, result_key, error_code, webhook_url, created_at, finished_at
FROM jobs
WHERE id = $1 AND user_id = $2;

-- name: ScrubJobOptions :exec
-- Replaces a finished job's options with a minimal, non-sensitive subset (no headers, cookies, scripts, URL query).
UPDATE jobs SET options = $2::text::jsonb WHERE id = $1;

-- name: FailStaleJobs :many
UPDATE jobs
SET status = 'failed', error_code = 'render_timeout', finished_at = now(), options = '{}'::jsonb
WHERE status IN ('queued', 'running') AND created_at <= now() - interval '1 hour'
RETURNING id, user_id, api_key_id, status, options, result_key, error_code, webhook_url, created_at, finished_at;

-- name: ListUnfinishedJobs :many
SELECT id, user_id, api_key_id, status, options, result_key, error_code, webhook_url, created_at, finished_at
FROM jobs
WHERE status IN ('queued', 'running') AND created_at > now() - interval '1 hour';

-- name: InsertWebhookDelivery :exec
INSERT INTO webhook_deliveries (job_id, attempt, status_code, response_ms, error, next_attempt_at)
VALUES ($1, $2, $3, $4, $5, $6);

-- name: ListPendingDeliveries :many
SELECT job_id, attempt, next_attempt_at
FROM (
  SELECT DISTINCT ON (job_id) job_id, attempt, next_attempt_at
  FROM webhook_deliveries
  -- retries end after about 2.6 h, so older rows never matter
  WHERE created_at > now() - interval '1 day'
  ORDER BY job_id, attempt DESC
) latest
WHERE next_attempt_at IS NOT NULL;

-- name: GetJobByID :one
SELECT id, user_id, api_key_id, status, options, result_key, error_code, webhook_url, created_at, finished_at
FROM jobs
WHERE id = $1;

-- name: GetStorageTarget :one
SELECT id, user_id, kind, endpoint, bucket, region, credentials_enc
FROM storage_targets
WHERE id = $1 AND user_id = $2;

-- name: InsertRequests :copyfrom
INSERT INTO requests (user_id, api_key_id, created_at, source, target_host, format, status, error_code, cache_hit, duration_ms, bytes, object_key)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12);
