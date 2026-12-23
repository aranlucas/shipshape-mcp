# Setup

This guide configures the private, single-owner Shipshape deployment. The
commands below are a reference for setting up another instance. This instance
uses the `shipshape-for-aranlucas` GitHub App (ID `5337206`), installed on
`aranlucas` and `sidequest-labs`, and the private `aranlucas/practices` catalog.

## 1. Create the GitHub App

In GitHub, open **Settings → Developer settings → GitHub Apps → New GitHub
App**. Use these values:

- App name: `Shipshape Personal Practices` (or another unique name).
- Homepage URL: `${PUBLIC_ORIGIN}`.
- User sign-in is handled by the central Auth Worker; the installation App needs no Shipshape login callback.
- Turn **Request user authorization (OAuth) during installation** off.
- Enable **Webhook** and set the URL to `${PUBLIC_ORIGIN}/github/webhook`.
- Generate a long random webhook secret and store it in your password manager.

The App permissions are:

| Permission     | Level          | Purpose                                                                    |
| -------------- | -------------- | -------------------------------------------------------------------------- |
| Metadata       | Read-only      | List repositories available to an installation                             |
| Contents       | Read and write | Read repository files; write practice edits only in the catalog repository |
| Administration | Read-only      | Read security analysis, rulesets, and branch protection                    |
| Pull requests  | Read-only      | Not used by the code today                                                 |

Contents write is required at the App level because GitHub permissions are
App-wide. Shipshape narrows every installation token it mints, and GitHub
enforces the narrower grant:

- Inventory, catalog reads, and evaluation use a token limited to Metadata,
  Contents, and Administration, all read-only. It is cached in `OAUTH_KV`.
- A catalog write mints a token for that write alone. It has Contents write on
  `CATALOG_REPO` (normally `aranlucas/practices`) and nothing else, and it is
  never cached.

GitHub's REST repository endpoint shows merge settings only to tokens with
Contents write, so evaluation reads them through the GraphQL API instead. It
does not write to the repositories being evaluated.

Subscribe to these events:

- `push`
- `installation`
- `installation_repositories`
- `repository`

After creating the App, save its App ID. Generate
the private key, keep the downloaded file outside the repository as `app.pem`,
and convert it to the PKCS#8 PEM format expected by the Worker:

```sh
openssl pkcs8 -topk8 -nocrypt -in app.pem -out app.pkcs8.pem
```

Do not commit either key file. The webhook signature is checked with HMAC-SHA256
against `GITHUB_WEBHOOK_SECRET` using the `X-Hub-Signature-256` header.

## 2. Install the App and identify the owner

Install the App on both `aranlucas` and `sidequest-labs`. Select **All
repositories** in each installation. This gives inventory access to personal
and organization repositories, including private repositories.

Find the numeric account ID of each installation account for
`ALLOWED_INSTALLATION_ACCOUNTS`:

```sh
gh api users/aranlucas --jq .id     # 6351530
gh api orgs/sidequest-labs --jq .id # 343125132
```

Set `OWNER_SUB` to the owner's shared Auth user ID (the exact `sub` claim).
Keep the numeric GitHub IDs for installation filtering only. A missing or blank
subject binding denies access. When upgrading, set the new secret first, deploy,
verify dashboard and MCP access, then remove the old GitHub owner setting.
Existing dashboard sessions lack a subject and require a fresh sign-in.

## 3. Create Cloudflare resources

Use the project-pinned `cf` CLI after authenticating to the intended Cloudflare
account. D1 migration commands require a database UUID, not a name or binding.

Create the D1 database, KV namespace, evaluation and ingress queues, and dead-letter queues:

```sh
cf d1 create --name shipshape
cf kv namespaces create --title shipshape-oauth
cf queues create --queue-name shipshape-evaluations
cf queues create --queue-name shipshape-webhooks
cf queues create --queue-name shipshape-evaluations-failed
cf queues create --queue-name shipshape-webhooks-failed
```

For another instance, put the returned D1 UUID in `package.json`'s
`config.d1DatabaseId` and the KV ID in `PRODUCTION_KV_ID` in
[`src/deployment-resources.ts`](../src/deployment-resources.ts). Align queue names
and triggers in [`cloudflare.config.ts`](../cloudflare.config.ts) if renamed.
Apply all checked-in migrations before enabling consumers; the release commands
below do this for production.

## 4. Configure deployed secrets and text bindings

Text bindings are read from the build environment by
[`cloudflare.config.ts`](../cloudflare.config.ts), which falls back to this
instance's values. For another instance, export them before building:

```sh
export GITHUB_APP_ID='<app-id>'
```

Set the secret bindings with the installed CLI. Keep the values in local shell
variables or a password manager and never paste real values into this guide or
the repository:

```sh
export OWNER_SUB='<shared-auth-user-id>'
export GITHUB_APP_PRIVATE_KEY="$(<app.pkcs8.pem)"
export GITHUB_WEBHOOK_SECRET='<webhook-secret>'

cf workers secrets update OWNER_SUB --worker shipshape-mcp --text "$OWNER_SUB"
cf workers secrets update GITHUB_APP_PRIVATE_KEY --worker shipshape-mcp --text "$GITHUB_APP_PRIVATE_KEY"
cf workers secrets update GITHUB_WEBHOOK_SECRET --worker shipshape-mcp --text "$GITHUB_WEBHOOK_SECRET"
```

`ALLOWED_INSTALLATION_ACCOUNTS` is a comma-separated allowlist of numeric GitHub
account IDs, defaulting to `6351530,343125132` (`aranlucas` and
`sidequest-labs`). Set it for another instance; installing the public App alone
does not grant Shipshape access to an account. Logins are refused: after a
rename, anyone can register the old login and install the App under it. A login
entry fails inventory sync and webhook handling with a configuration error, and
the stored inventory is left untouched.

`CATALOG_REPO` is configured as a text binding and defaults to
`aranlucas/practices`. Set `CATALOG_REPO=owner/name` in the deployment
environment before building or deploying when the catalog repository moves.
The catalog lookup and write allowlist compare repository names
case-insensitively; keep the configured value aligned with an installed
repository.
`PUBLIC_ORIGIN` is the deployed Worker origin and is used to build the OAuth
dashboard callback, resource identifier, and same-origin write checks. The webhook URL uses the same origin.

Configure central Auth before signing in; see [Central Auth](#central-auth).
Shipshape needs no dashboard client secret.

`MCP_ALLOWED_ORIGINS` is an optional JSON array of additional browser origins.
The Worker's own origin is always allowed. Origin-less native clients are
accepted; other browser origins must be configured explicitly.

The `OAUTH_KV` binding keeps its historical name. It caches installation tokens
and the dashboard's Auth client registration, and holds browser-bound PKCE state
and hashed session records. MCP client grants live in Auth, not here.

Secrets must be configured on the production Worker as well as on any Preview.
A successful Preview deployment does not configure production credentials.
To upload all three secrets together with a production deployment, put them in a
protected JSON file outside the repository and use:

```sh
pnpm build
pnpm run deploy --dry-run
pnpm db:migrate
pnpm run deploy --secrets-file /secure/path/app-secrets.json
```

Use these release paths:

| Task                                     | Command                     |
| ---------------------------------------- | --------------------------- |
| Local production release                 | `pnpm release`              |
| Workers Builds build command             | `pnpm run build`            |
| Workers Builds deploy command            | `pnpm release:ci`           |
| Validate without migrations or upload    | `pnpm dry-run`              |
| Validate an existing production artifact | `pnpm run deploy --dry-run` |

A release validates the prebuilt production artifact, then applies migrations,
then uploads it, stopping on failure. `config.d1DatabaseId` supplies the UUID to
both `db:migrate` and the Worker binding. Build and release from the same checkout;
reusing an old artifact after changing resource configuration can migrate the
wrong database. Direct `cf deploy` or `pnpm run deploy` bypasses migrations.
Never append `--dry-run` to a release command: use the dedicated validation path.
Keep migrations out of `predeploy` hooks, which can run even for a deploy dry run.

Deployment options such as `--secrets-file`, `--tag`, and `--message` can be passed
to `pnpm run deploy`. The build token needs D1 edit and Worker deployment access.
For a named CLI profile, build first, then use the same profile for all three
steps: `pnpm run deploy --dry-run --profile <name>`,
`pnpm db:migrate --profile <name>`, and `pnpm run deploy --profile <name>`.

Serialize production releases. Migrations precede upload, so schema changes must
support the running Worker and any version needed for rollback. Worker rollback
does not undo D1 writes. Prefer additive changes; contract the schema only after
old code cannot return. After a migration failure, inspect applied migration
bookkeeping and database state before retrying. Do not assume the entire release
rolled back or that each `cf` migration created a separate backup. D1 Time Travel
is a separate recovery operation; verify the account's recovery window before
relying on it. See [Worker rollback constraints](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
and [D1 recovery](https://developers.cloudflare.com/d1/reference/time-travel/).

After deployment, sign in and choose **Find my repositories**. On an empty
database this imports the App's installed repositories, loads the catalog,
and queues their first checks. The production queue consumer must be deployed
for those checks to complete; a Preview alone cannot process them.

### Central Auth

Shipshape is an OAuth resource server. The central Auth Worker
([sidequest-labs/auth](https://github.com/sidequest-labs/auth)) owns GitHub
sign-in, account linking, consent, client registration, tokens and revocation.
Repository access uses the GitHub App's installation tokens, not user tokens.

| Setting                    | Value                                                      |
| -------------------------- | ---------------------------------------------------------- |
| Issuer                     | `https://auth.aranlucas.workers.dev/api/auth`              |
| JWKS                       | `${issuer}/jwks`                                           |
| Public client registration | `${issuer}/oauth2/register`                                |
| Shipshape resource         | `https://shipshape-mcp.aranlucas.workers.dev/mcp`          |
| Scope                      | `shipshape:access`                                         |
| Dashboard callback         | `https://shipshape-mcp.aranlucas.workers.dev/callback/web` |

Auth must declare that resource and scope, allow public PKCE client registration
for it, and add `github_id` (the numeric account ID as a string) and
`github_login` claims only for a verified linked GitHub account. Link the owner's
GitHub account on [Auth's account page](https://auth.aranlucas.workers.dev/account)
before signing in. Shipshape verifies the RS256 signature, pinned issuer, exact resource
audience, `at+jwt` type, expiry and scope, then compares `sub` with
`OWNER_SUB`. It rejects proof-bound tokens and any other account.

The dashboard registers a public client with an exact callback, caches its ID in
KV for a day, and signs in with code + S256 PKCE. Its cookie holds only an opaque
secret; KV stores a hash of it, the verified subject and GitHub identity, and an expiry no
later than the Auth access token's. No access, refresh or GitHub token is stored.
Login state is a KV `get` then `delete`, which is not an atomic consume-once;
PKCE and the browser binding are what protect it.

Local and preview deployments derive their callback and resource from
`PUBLIC_ORIGIN`, or the request origin when it is empty. Declare those exact URLs
on a development Auth instance; production Auth does not trust other origins.

## 5. Create the private catalog repository

Shipshape's built-in practices (`catalog-seed/practices/`) ship inside the
Worker. The catalog repository holds only your changes, so it can start with
nothing but an initial commit:

```sh
gh repo create aranlucas/practices --private --add-readme
```

Install the GitHub App on it and include its owner's account ID in `ALLOWED_INSTALLATION_ACCOUNTS`.

If the catalog disappears from inventory, the daily sweep logs
`sweep_using_stored_catalog` with the snapshot's original `loadedAt` timestamp.
The sweep uses the last commit loaded from that repository, including its
overrides and disabled practices. Check `CATALOG_REPO` and restore the App's
access so the next sweep can pick up changes. Without a matching stored
catalog the sweep fails before queuing evaluations.

The catalog layout is `practices/<id>/practice.yml`, with optional
`instructions.md` and `files/` content. The effective catalog is the built-ins
overlaid by this repository:

- a folder whose id matches a built-in overrides it;
- a `practices/<id>/disabled` file turns that built-in off;
- any other folder adds a custom practice.

The dashboard writes these for you: saving a practice commits its folder,
**Turn off** writes the marker, and **Reset to built-in** or **Turn back on**
removes the folder. Each write is validated and committed only to this
allowlisted catalog repository. A copy identical to its built-in still stops
built-in updates from reaching that practice; the Practices page flags it so
you can reset it.

## 6. Local development

Copy the example file and fill it with development-only values:

```sh
cp .dev.vars.example .dev.vars
pnpm ui:build
pnpm dev
```

The local D1 database starts empty. Apply the migrations to it once per
local state directory, using the local explorer the dev server prints at
startup (`/cdn-cgi/local/explorer/api`). In the shell running these commands,
set `LOCAL_ORIGIN` to that local server origin:

```sh
LOCAL_ORIGIN='<local-server-origin>'
DB_ID=$(curl -s "$LOCAL_ORIGIN/cdn-cgi/local/explorer/api/d1/database" | jq -r '.result[0].uuid')
for file in migrations/*.sql; do
  jq -n --rawfile sql "$file" '{sql: $sql}' |
    curl -s -X POST -H 'Content-Type: application/json' --data @- \
      "$LOCAL_ORIGIN/cdn-cgi/local/explorer/api/d1/database/$DB_ID/raw"
done
```

`.dev.vars` (dotenv syntax, ignored by Git) holds all three secrets. Text
bindings such as `GITHUB_APP_ID` and `CATALOG_REPO` come from the shell
environment when `cloudflare.config.ts` is evaluated and otherwise default to
this instance's values; export them before `pnpm dev` to override.

`pnpm dev` runs under Portless, which sets `PORTLESS_URL`; in development
`PUBLIC_ORIGIN` defaults to it. When running Vite directly, set `PUBLIC_ORIGIN`
to the local server origin. It controls the OAuth callback, the MCP resource and
same-origin write checks.

Before opening the dashboard, configure the local `/mcp` resource and exact
`/callback/web` redirect in a development Auth instance. Keep the GitHub webhook URL
aligned with the local `PUBLIC_ORIGIN`. Local D1 and Queue
simulations are safe for development; use the configured Cloudflare resources
only when you intentionally test the deployed integration.

## 7. Branch previews

`pnpm preview` builds and deploys the current branch without queue consumers
or cron triggers, which Cloudflare Previews do not support. The dashboard
login and MCP discovery use the incoming Preview origin. Configure that exact
`https://<preview-host>/mcp` resource and `/callback/web` redirect in a test Auth
instance before testing sign-in.

Preview secrets are separate from production secrets. To deploy the current
checkout with [Preview secrets](https://developers.cloudflare.com/changelog/post/2026-12-08-general-availability/),
put `GITHUB_APP_PRIVATE_KEY` (PKCS#8), `OWNER_SUB` and `GITHUB_WEBHOOK_SECRET`
in a protected JSON file outside the repository. Run the following command
from the branch you intend to deploy.

```sh
pnpm run preview --preview-name '<branch-name>' --secrets-file /secure/path/preview-secrets.json
```

This replaces the code and supplies secrets for the named Preview. Do not use
a production `workers secrets` command when the intended target is a Preview.

Previews require dedicated resources and do not fall back to production:

```sh
cf d1 create --name shipshape-preview
cf kv namespaces create --title shipshape-preview-oauth
cf queues create --queue-name shipshape-preview-evaluations
cf queues create --queue-name shipshape-preview-webhooks
```

The project records its shared preview resource IDs in `package.json` as
`config.previewD1DatabaseId` and `config.previewOAuthKvId`, so Workers Builds
can build previews without additional build variables. Set
`PREVIEW_D1_DATABASE_ID` or `PREVIEW_OAUTH_KV_ID` to override either binding for
a branch that needs its own resources. Both must differ from production.
Apply migrations to the preview database explicitly with
`cf d1 migrations apply <PREVIEW_DATABASE_ID> --dir migrations`. The build fails
if neither project config nor the environment supplies the resource IDs, or if
they point at production.

`cf previews deploy` selects isolated resources even when Vite uses its default
production mode. `pnpm build:preview` selects the same resources with
`--mode preview` and validates the build without uploading it. CI and
`pnpm check` build both preview and production modes; the production build runs
last so the final artifact remains ready for a production release.

Preview dashboard/API reads and sign-in work against those separate resources.
Dashboard mutations and webhook acceptance return `403`; built-in maintenance
is disabled. Previews have no consumers or cron triggers. Seed the preview D1
catalog/results with test data, and use local simulation for the full processing
flow. A preview never writes the configured GitHub catalog through its API.

## 8. Failed evaluation jobs

Queue publication failures do not undo accepted jobs. The minute trigger
redispatches the outbox and recovers expired ten-minute leases. Persisted job
attempts cap retries even if an ambiguous send creates another queue delivery.
A job at the attempt limit becomes failed; structured logs include job and run
IDs without credentials or repository file contents.

Inspect durable failures with D1 SQL:

```sql
SELECT id, run_id, repo_full_name, attempts, failure, completed_at
FROM evaluation_jobs WHERE status = 'failed' ORDER BY completed_at DESC;
```

A dashboard Refresh creates a new run to retry after fixing the underlying
issue. Do not reset the aggregate pending counter manually; reconciliation
repairs it from job state. After an ingress or platform outage, inspect both
dead-letter queues and replay failed ingress events with their original delivery
IDs. Terminal evaluation jobs stay in D1 for diagnosis and never enter a DLQ.
