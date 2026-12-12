# apps/web

Next.js (App Router) dashboard, playground, landing and docs, deployed to Vercel (PRD: "Dashboard").

- Run: `pnpm --filter @repo/web dev` (or `pnpm dev` from the root for all TS apps).
- Build: `pnpm --filter @repo/web build`. Typecheck: `pnpm --filter @repo/web typecheck` (runs `next typegen` first).
- Test: `pnpm --filter @repo/web test`.
- Stack: shadcn/ui on Base UI via `@repo/ui` (Tailwind v4, `next-themes`), tRPC + React Query, Drizzle over Neon `neon-http`, better-auth (sign-up disabled), Zustand for playground state, react-hook-form + Zod.
- Add UI components from this directory: `pnpm dlx shadcn@latest add <name>` (writes to `packages/ui`; `components.json` here routes it). Import as `@repo/ui/components/<name>`; `cn` from `@repo/ui/lib/utils`.
- Rules: no StyleX, no Radix-flavoured shadcn. Every render goes through the Go API server-side with the user's key (tRPC or route handler), never from the browser to the API host. Render option types come from `@repo/schema`; never redefine them here. Base URLs come from `PUBLIC_APP_URL` / `PUBLIC_API_URL`.
- Status: Phase 5 dashboard implemented (see docs/HANDOFF.md). Server code is in `src/server` (`server-only`); tRPC routers in `src/server/routers`.
