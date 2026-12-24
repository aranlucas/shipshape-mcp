# Security policy

Shipshape is a single-owner service. The configured Auth user may sign in to
the dashboard and authorize MCP access; every other Auth account is rejected.
Central Auth owns GitHub social sign-in and explicit account linking at
`https://auth.aranlucas.workers.dev/account`. Shipshape accepts only RS256-signed,
resource-bound `shipshape:access` JWTs from `https://auth.aranlucas.workers.dev/api/auth` with a linked GitHub identity and an exact `sub` match to `OWNER_SUB`. Dashboard code exchanges use
PKCE and browser-bound state; local sessions expire with the issued access
token.

Repository access comes from a GitHub App installed on the owner's personal and
organization accounts, so the service can evaluate private repositories without
using a long-lived user token.

The Worker reads repository metadata, files, workflows, settings, and branch
protection through installation tokens. It takes bounded snapshots at a
repository's default-branch commit; it does not clone repositories or execute
repository code. Results are stored in D1 and evaluation work is delivered by a
Cloudflare Queue.

The dashboard can write practice definitions. Each write uses its own
installation token, which GitHub limits to Contents write on the configured
private catalog repository (`CATALOG_REPO`, normally `aranlucas/practices`).
Accepting a failure writes only to D1 and is available only in the dashboard, never
through MCP. Evaluation and inventory use read-only tokens. The Worker does not write to
evaluated repositories. Installations are accepted only for allowlisted numeric
account IDs, never by login.

Please report vulnerabilities through GitHub's private vulnerability reporting
flow for this repository. Do not include active credentials in a public issue.

Useful reports include:

- owner-gate, OAuth redirect, consent, session, state, or CSRF bypasses;
- cross-account or cross-repository data exposure;
- a path that bypasses the catalog write allowlist or mutates an evaluated repository;
- webhook signature bypasses or unsafe handling of GitHub App credentials;
- server-side request forgery, unsafe client-metadata rendering, or code execution.

The supported deployment is the current `main` branch on Cloudflare Workers.
Security fixes are prioritized over feature compatibility.
