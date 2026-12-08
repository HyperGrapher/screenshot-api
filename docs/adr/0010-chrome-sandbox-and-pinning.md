# 0010. Chromium sandbox on, Chrome version pinned

Status: accepted

## Context
The worker renders untrusted pages. Running Chromium with `--no-sandbox` removes a defence layer, and an
unpinned `chrome-headless-shell@stable` makes renders change between image builds.

## Decision
- The sandbox is on by default (`CHROME_SANDBOX=true`). The worker image runs as a non-root user so it works.
  `CHROME_SANDBOX=false` is only for root dev containers without user namespaces.
- The image takes `CHROME_VERSION` as a build arg; production builds pass an exact version.
- The image uses `tini` as PID 1 and starts Node with `--import tsx`; SIGTERM triggers a drain bounded by `WORKER_DRAIN_MS`.

## Consequences
Fly machines must permit unprivileged user namespaces; if not, set `CHROME_SANDBOX=false` knowingly.
The Dockerfile changes were not built in this session (no Docker available) and need a first build check.
