#!/bin/bash
# SessionStart hook for Claude Code cloud sessions (registered in .claude/settings.json).
# Starts local Postgres and installs JS, Go and Python dependencies.
# Each install runs only when a file that decides what gets installed has changed.
set -euo pipefail

[ "${CLAUDE_CODE_REMOTE:-}" != "true" ] && exit 0
cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/..}"

LOCAL_DATABASE_URL="postgres://app:app@localhost:5432/screenshot"

# --- Session env: local database and system Chrome ---------------------------
if [ -n "${CLAUDE_ENV_FILE:-}" ]; then
  {
    echo "export DATABASE_URL=\"\${DATABASE_URL:-$LOCAL_DATABASE_URL}\""
    echo "export DATABASE_URL_UNPOOLED=\"\${DATABASE_URL_UNPOOLED:-$LOCAL_DATABASE_URL}\""
    [ -x /usr/bin/google-chrome ] && echo 'export CHROME_PATH="${CHROME_PATH:-/usr/bin/google-chrome}"'
    echo 'export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1'
  } >> "$CLAUDE_ENV_FILE"
fi

# --- Postgres -----------------------------------------------------------------
# A Postgres problem must not stop the dependency installs below.
service postgresql start >/dev/null || echo "session-start: postgres failed to start" >&2
for _ in $(seq 1 30); do
  pg_isready -q -h localhost -p 5432 && break
  sleep 1
done
pg_isready -q -h localhost -p 5432 || echo "session-start: postgres is not accepting connections" >&2

# --- JS (pnpm workspace) ------------------------------------------------------
hashes=node_modules/.session-start.sha256
if [ -f pnpm-lock.yaml ] && ! sha256sum --check --status "$hashes" 2>/dev/null; then
  rm -f "$hashes"
  pnpm install --frozen-lockfile --prefer-offline
  sha256sum scripts/session-start.sh pnpm-lock.yaml pnpm-workspace.yaml package.json \
    apps/*/package.json packages/*/package.json > "$hashes"
fi

# --- Go (apps/api) ------------------------------------------------------------
if [ -f apps/api/go.mod ]; then
  gohashes="$(cd apps/api && go env GOMODCACHE)/.session-start-api.sha256"
  if ! sha256sum --check --status "$gohashes" 2>/dev/null; then
    rm -f "$gohashes"
    (cd apps/api && go mod download)
    sha256sum "$PWD/scripts/session-start.sh" "$PWD/apps/api/go.mod" "$PWD/apps/api/go.sum" > "$gohashes"
  fi
fi

# --- Python (sdks/python) -----------------------------------------------------
if [ -f sdks/python/uv.lock ]; then
  pyhashes=sdks/python/.venv/.session-start.sha256
  if ! sha256sum --check --status "$pyhashes" 2>/dev/null; then
    rm -f "$pyhashes"
    (cd sdks/python && uv sync --frozen)
    sha256sum scripts/session-start.sh sdks/python/pyproject.toml sdks/python/uv.lock > "$pyhashes"
  fi
fi

exit 0
