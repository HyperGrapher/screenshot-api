# 0007: Chromium only; Obscura dropped

Status: accepted. Supersedes the engine part of ADR 0003.

## Context

The PRD offered Obscura as an opt-in lite engine (`engine=obscura`). Spike B (ADR 0003) ran it, and
the product is a screenshot API: customers compare output with Chrome. A second engine meant a second
fidelity story, per-option support rules (`option_not_supported_by_engine`), a compare view for
engines and a second set of failure modes, for a demo that does not need a low-memory mode.

## Decision

Chromium (`chrome-headless-shell`) is the only engine. There is no `engine` option.

- Removed: the `engine` option and enum (`packages/schema`), `option_not_supported_by_engine`, the
  engine part of the cache key (existing cache entries are simply not found again), the `engine`
  column of `requests` (migration `0002`), the engine metric label, the playground engine select and
  the requests-page engine filter, the Obscura spike and its results.
- Kept: the worker's small `RenderEngine` interface, so tests can fake the browser and another
  engine could be added later (it would come back as a new option and a new ADR).
- The playground's compare view now renders the same options with and without the blockers, which
  shows what clean capture removed.

## Consequences

- Fewer moving parts and a smaller contract. Changing the cache key invalidates existing renders once.
- Memory floor is Chromium's; the hosting plan assumes 1–2 GB for the worker.
