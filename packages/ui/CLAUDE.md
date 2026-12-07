# @repo/ui

Base UI primitives wrapped and styled with StyleX, plus tokens (PRD: "Dashboard" → "UI build rules").

- Status: empty until Spike A (StyleX compiler plugin with the Next bundler) is written up as an ADR.
- Test: `pnpm --filter @repo/ui test`.
- Rules: no shadcn, no Tailwind. Tokens live in `defineVars` (color, space, radius, type); light/dark via `createTheme`. Components: Button, Input, Select, Dialog, Tabs, Toast, Tooltip, Switch, Table.
