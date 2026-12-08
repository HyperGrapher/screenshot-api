# 0009: What a signed URL protects

Status: accepted (docs/CODE_REVIEW.md, API-001). Numbered 0009 because 0008 is the egress proxy.

## Context

Every signed URL has to contain the `access_key`, and the API also accepted the access key alone,
from the query string. So anyone holding a shared link could drop `signature` and `expires` and
render anything on the owner's quota with no expiry, `POST` the signed query with a different
body (the body is not signed), or read `/v1/usage` and `/v1/jobs/{id}`. The docs promised the
opposite.

## Decision (owner: unsigned query-string keys do not need to keep working)

- `GET /v1/take`: the key may come from `X-Access-Key`, or from `access_key` in the query string
  **only** together with a valid `signature` (and unexpired `expires`, if given).
- `POST /v1/take`, `GET /v1/jobs/{id}`, `GET /v1/usage`: `X-Access-Key` only. A `signature`
  parameter is rejected with 400 `invalid_options`; a key only in the query string is
  `missing_access_key`.
- Header auth with the key alone is unchanged: server-side callers keep their key private.
- Canonicalisation is unchanged, so `testdata/signing-vectors.json` still passes everywhere.

## Consequences

Old `?access_key=` links without a signature stop working. The SDKs, MCP server and dashboard
already used the header or signed URLs. Tests: `TestStrippedSignatureIsRejected`,
`TestSignedQueryCannotAuthorizePOST`, `TestQueryKeyCannotReadUsageOrJobs`,
`TestHeaderAuthStillWorks`.
