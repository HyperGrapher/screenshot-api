# apps/web

Next.js (App Router) dashboard, playground, landing and docs, deployed to Vercel (PRD: "Dashboard").

- Run: `pnpm --filter @repo/web dev` (or `pnpm dev` from the root for all TS apps).
- Build: `pnpm --filter @repo/web build`. Typecheck: `pnpm --filter @repo/web typecheck` (runs `next typegen` first).
- Test: `pnpm --filter @repo/web test`.
- Stack: StyleX + Base UI via `@repo/ui`, tRPC + React Query, Drizzle over Neon `neon-http`, better-auth (sign-up disabled), Zustand for playground state, react-hook-form + Zod.
- Rules: no shadcn, no Tailwind. Every render goes through the Go API server-side with the user's key (tRPC or route handler), never from the browser to `fly.dev`. Render option types come from `@repo/schema`; never redefine them here. Base URLs come from `PUBLIC_APP_URL` / `PUBLIC_API_URL`.
- Status: placeholder page only. StyleX wiring waits for Spike A.
