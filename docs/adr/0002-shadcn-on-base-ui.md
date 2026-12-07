# 0002. shadcn/ui on Base UI for the dashboard

Date: 2026-12-07 · Status: accepted · Supersedes the StyleX choice in the PRD

## Context

The PRD chose StyleX + Base UI and called for Spike A to check that StyleX compiles under Next 16. The spike (PostCSS plugin + Babel plugin) worked under Turbopack and webpack, with three findings:

- Next's Babel loader rejects `babel.config.cjs`/`.mjs`, so `apps/web` cannot be an ES module package.
- StyleX tokens must be imported straight from the `.stylex.ts` file, not through a barrel export.
- Themes must be applied above Base UI portals (on `<body>`), or dialogs stay light in dark mode.

Every component would still be hand-built. The owner then chose to use shadcn/ui, which now ships a Base UI flavour.

## Decision

Use shadcn/ui with Base UI primitives (`base-nova` style) and Tailwind v4, following the CLI's monorepo layout: components and `globals.css` live in `packages/ui`, `apps/web/components.json` routes `shadcn add` there. Theme switching uses `next-themes` (`class` attribute on `<html>`). StyleX is removed.

## Consequences

- Faster dashboard build-out: accessible components come with a coherent look, and we still own the source.
- Tailwind becomes part of the toolchain (`@tailwindcss/postcss`). Biome lints the CSS with `css.parser.tailwindDirectives`.
- Generated components are reformatted by Biome after each `shadcn add`; re-adding with `--overwrite` will undo local edits.
- Fonts use a system stack instead of `next/font/google`, so `next build` needs no network.
