-- name: GetAPIKeyByAccessKey :one
SELECT id, user_id, access_key, secret_key_enc, revoked_at
FROM api_keys
WHERE access_key = $1;
