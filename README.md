# Shipshape

[![CI](https://github.com/aranlucas/shipshape-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/aranlucas/shipshape-mcp/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/aranlucas/shipshape-mcp)](LICENSE)

Shipshape checks Lucas's engineering practices across personal and organization
repositories, including private repositories. A GitHub App reads repositories;
the dashboard and MCP show stored evidence as `pass`, `fail`, `unknown`, or
`not_applicable`. Only the configured owner can sign in.

## Connect

```bash
codex mcp add shipshape \
  --url https://shipshape-mcp.aranlucas.workers.dev/mcp \
  --oauth-client-registration auto
```

The MCP tools are `maintenance_priorities`, `practices_overview`, `repo_practices`,
and `practice_detail`. `maintenance_priorities` (also `GET /app/api/priorities`)
groups failing results by practice and ranks them by how many active repositories
fail. It includes the failing checks as evidence and lists unknown results separately.
The [dashboard](https://shipshape-mcp.aranlucas.workers.dev/app) and MCP use
[central Auth](https://auth.aranlucas.workers.dev/). Connect GitHub on its
[account page](https://auth.aranlucas.workers.dev/account) before signing in.
[Central Auth setup](docs/setup.md#central-auth) covers the resource, scope and
owner gate.

## Practices

Built-in practices ship from [`catalog-seed/practices/`](catalog-seed/practices).
The private `aranlucas/practices` repository supplies overrides, custom practices,
and disabled markers. [Catalog setup](docs/setup.md#5-create-the-private-catalog-repository)
explains how to edit or reset them without blocking future built-in updates.

Each practice's `instructions.md` contains remediation guidance and check limits.
The [coverage gaps](docs/practice-coverage.md) explain where a passing result still
needs review. The Worker never executes repository code or writes to evaluated
repositories; dashboard edits write only to the allowlisted catalog repository.

## Develop

```bash
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` runs typecheck, lint, format check, tests, a preview build and a
production deploy dry run. It never applies migrations or deploys.

Run `pnpm test:e2e` for the same headless Chromium dashboard test as CI.
The test runner downloads its pinned browser on first use. On a fresh Linux
machine, provision the browser's system libraries once with
`pnpm exec e2e-web install chromium --with-deps` first. The pre-push hook runs
`pnpm check`, the dashboard test, and `git diff --check`.

For dashboard work without credentials, run `pnpm ui:dev` and open
`http://localhost:5200/app/`. It uses fixture data.

For the full Worker, copy `.dev.vars.example` to `.dev.vars` and follow
[local setup](docs/setup.md#6-local-development), including development Auth
configuration and local migrations. Run `pnpm ui:build` before `pnpm dev` so the
Worker can serve the dashboard bundle.

[Deployment setup](docs/setup.md#4-configure-deployed-secrets-and-text-bindings)
covers production releases, migration safety, and Workers Builds.

- [Architecture and consistency boundaries](docs/architecture.md)
- [Security and private reporting](SECURITY.md)
- [Roadmap](ROADMAP.md)
