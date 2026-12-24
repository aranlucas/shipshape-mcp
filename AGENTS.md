# Agent notes

- `catalog-seed/practices/` ships inside the Worker as the built-in practices (`src/practices/built-in.ts`). `CATALOG_REPO` (`aranlucas/practices`) layers overrides, custom practices, and `disabled` markers on top; `composeCatalog` in `src/practices/catalog.ts` decides the effective set.
- Worker tests run with no built-ins (an alias in `vitest.config.ts`); test layering in `test/practices/compose-catalog.test.ts`, or add sources to `test/helpers/no-built-in-sources.ts` within a test.
- The dashboard dev server (`pnpm ui:dev`) derives practice definitions from `catalog-seed/` through `src/ui/dev/fixtures.ts`; only repositories and outcomes are synthetic.
- Evaluation never executes repository code or writes to evaluated repositories; unavailable evidence is `unknown`, never `pass`. Catalog writes go only to `CATALOG_REPO`.
- Changing any file under `catalog-seed/` changes the built-in version, so every stored result goes stale and all repositories are requeued on the next deploy.
- Run `pnpm check` before opening a pull request. It takes about 25 seconds with caches. Fixtures skip live GitHub and Auth. Fix shared Oxforge findings rather than suppressing them.

## Releases

- `pnpm release` validates, migrates, then uploads. `pnpm run deploy` bypasses migrations. Never append `--dry-run` to a release command; use `pnpm dry-run`. Keep migrations out of `predeploy` hooks.
- Migrations precede upload and Worker rollback does not undo them, so schema changes must support the running Worker and any rollback version. After a migration failure, inspect the database before retrying.
- Previews must never use production D1 or KV.

## Conventions

- **Scripts:** before adding a script file or a package script that runs one, try a flag of an existing tool, its config, a maintained plugin, a one-line package script, then a test in Vitest. A custom script is only for repo-specific behavior: its first comment says which native option failed and why, it has a test, and the PR quotes that comment.
- **Libraries:** before hand-writing general-purpose code, use a maintained, typed library, preferring existing dependencies. A PR that adds a dependency says why; a PR that hand-writes covered functionality names the library and why it didn't fit.
- **Tests:** first state the behavior protected, a credible mistake it should catch, and an independently justified expected result. Test contracts, not internals; don't repeat implementation logic in assertions or mocks. Never delete or weaken a failing test to make the suite pass.
