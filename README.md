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

Connect GitHub on the [Auth account page](https://auth.aranlucas.workers.dev/account),
then sign in to the [dashboard](https://shipshape-mcp.aranlucas.workers.dev/app) or MCP.

Built-in practices ship from [`catalog-seed/practices/`](catalog-seed/practices). The
private `aranlucas/practices` repository holds only overrides, custom practices and
`disabled` markers; the dashboard writes them. Shipshape never executes repository code
or writes to evaluated repositories.

A deliberate failure can be accepted from the dashboard with a reason and an optional end
date. It counts again when the date passes, the practice's checks change, or another of
its checks starts failing.

## Develop

```bash
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` never applies remote migrations or deploys. On a fresh Linux machine, first
run `pnpm exec e2e-web install chromium --with-deps`.

For dashboard work without credentials, run `pnpm ui:dev` and open
`http://localhost:5200/app/`. It uses fixture data.

For the full Worker, copy `.dev.vars.example` to `.dev.vars` and fill it in, then run
`pnpm ui:build` and `pnpm dev`. The local D1 database starts empty: apply
`migrations/*.sql` through the local explorer API the dev server prints. Sign-in needs a
development Auth instance that declares your local `/mcp` resource and `/callback/web`
redirect.

## Setup

For your own instance:

1. Create a GitHub App with webhook URL `<origin>/github/webhook`, a random webhook
   secret, and user authorization during installation off. Grant Metadata and
   Administration read, and Contents read and write (writes go only to the catalog
   repository). Subscribe to `push`, `installation`, `installation_repositories` and
   `repository`. Convert its key to PKCS#8:
   `openssl pkcs8 -topk8 -nocrypt -in app.pem -out app.pkcs8.pem`.
2. Create a private catalog repository with an initial commit. Install the App on it and
   on every account you want checked.
3. Create the D1 database, KV namespace and four queues with `pnpm exec cf`. Put the D1
   ID in `package.json` (`config.d1DatabaseId`) and the KV ID in
   `src/deployment-resources.ts`. Previews need their own resources.
4. Export `GITHUB_APP_ID`, `CATALOG_REPO`, `PUBLIC_ORIGIN` and
   `ALLOWED_INSTALLATION_ACCOUNTS` (numeric GitHub account IDs) before building. Queue
   names and defaults are in `cloudflare.config.ts`.
5. In the [Auth service](https://github.com/sidequest-labs/auth), declare the resource
   `<origin>/mcp` with scope `shipshape:access`, and allow public PKCE clients for it.
6. Set the Worker secrets `OWNER_SUB` (the owner's exact Auth user ID; blank denies
   access), `GITHUB_APP_PRIVATE_KEY` and `GITHUB_WEBHOOK_SECRET`.
7. Run `pnpm release`, sign in, and choose **Find my repositories**.

Keep keys and secrets out of the repository. See [SECURITY.md](SECURITY.md) for private
reporting.
