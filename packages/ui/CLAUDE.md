# @repo/ui

shadcn/ui components on Base UI (`base-nova` style), Tailwind v4 (PRD: "Dashboard" → "UI build rules", ADR 0002).

- Add a component: from `apps/web`, run `pnpm dlx shadcn@latest add <name>`. The CLI writes into `src/components/` here and updates `src/styles/globals.css`. Then run `pnpm lint:fix` (Biome reformats the generated code).
- Exports: `@repo/ui/components/<name>`, `@repo/ui/lib/utils` (`cn`), `@repo/ui/hooks/<name>`, `@repo/ui/globals.css`, `@repo/ui/postcss.config`.
- Theme: CSS variables in `src/styles/globals.css` (`:root` and `.dark`); `next-themes` toggles the `dark` class on `<html>`, so portals (Dialog, Select, Toast) are themed too. Fonts are a system stack (no `next/font`, so builds need no network).
- Rules: edit generated components freely (we own the source), but keep Base UI primitives (`@base-ui/react`), never Radix. Planned: Button, Input, Select, Dialog, Tabs, Toast (sonner), Tooltip, Switch, Table.
