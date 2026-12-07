# 0001. Biome for linting and formatting

Date: 2026-12-07 · Status: accepted

## Context

The TypeScript side of the monorepo (Next.js app, worker, five packages) needs one linter and one formatter that run the same locally, in Claude Code sessions and in CI. Options: ESLint + Prettier, or Biome.

## Decision

Use Biome for lint and format across all TypeScript packages. The preset lives in `packages/config/biome.json`; the root `biome.json` extends it and `pnpm lint` runs `biome check .` once over the repo. Markdown, the Go module and the Python SDK are excluded (Go uses `gofmt`/`go vet`, Python uses ruff).

## Consequences

- One fast binary, no plugin graph, no separate Prettier config. Lint runs in milliseconds, so it is not a Turbo task.
- We give up `eslint-config-next` and `eslint-plugin-react-hooks`. Next.js 16 no longer runs ESLint during `next build`, and Biome's `useHookAtTopLevel` and `useExhaustiveDependencies` (enabled as errors in the preset) cover the hooks rules. Revisit if StyleX needs its ESLint plugin (`@stylexjs/eslint-plugin`) after Spike A.
