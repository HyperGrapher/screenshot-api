# @repo/config

Shared tooling config. No runtime code.

- `tsconfig/base.json`: strict base. `library.json` for workspace packages, `nextjs.json` for `apps/web`.
- `biome.json`: lint + format preset. The root `biome.json` extends it; run `pnpm lint` (or `pnpm lint:fix`) from the repo root.
- Change a rule here, not in individual packages. If a package truly needs an override, add a nested `biome.json` with `"root": false` and explain why in the PR.
