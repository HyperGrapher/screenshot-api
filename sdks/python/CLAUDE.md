# sdks/python

Python SDK (PRD: "SDKs and MCP server"). Packaged with uv. Implemented (Phase 6). Regenerate models after schema changes: `uv run python scripts/generate_models.py` (a test fails when `models.py` is stale).

- Setup: `uv sync`. Test: `uv run pytest`. Lint/format: `uv run ruff check .` and `uv run ruff format --check .`.
- Surface: `take`, `take_json`, `generate_signed_url`, `take_async`, `get_job`, `verify_webhook`; sync and async `httpx` clients.
- Rules: pydantic models are generated from `packages/schema`'s JSON Schema (`datamodel-code-generator`), never hand-written. Signing must pass `testdata/signing-vectors.json`, shared with Go and Node.
