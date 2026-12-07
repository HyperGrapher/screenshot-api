#!/bin/bash
[ "$CLAUDE_CODE_REMOTE" != "true" ] && exit 0
cd "$CLAUDE_PROJECT_DIR" || exit 1
service postgresql start >/dev/null
[ -f pnpm-lock.yaml ] && pnpm install --frozen-lockfile --prefer-offline
[ -f apps/api/go.mod ] && (cd apps/api && go mod download)
exit 0