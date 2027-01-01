Use `portless run` for the default web development server, for example
`portless run next dev` or `portless run vite`. Declare `portless` as a local
dev dependency. Preserve required preparation steps and Varlock loading.

Shipshape reads the committed scripts without executing them. It follows up to
eight simple aliases or preparation steps whose commands are recognized as
finite. It accepts local executable runners, Varlock, `--name`, `--app-port`
from 1 through 65535, `--port-var` and the `--` separator. It recognizes
common framework servers and explicit proxied Node, Bun, Go and Rust launchers.
A build, help command or a second script that merely mentions Portless cannot
satisfy the default web command.

The root check follows literal pnpm directory and workspace selectors, simple
parallel selectors, anchored script alternatives and Bun's all-workspace
development command. Each selected web server must use Portless. A workspace
may share the root dev dependency. A check scoped to an individual directory
requires that package to declare its own. Missing targets, cycles, incomplete
manifests, unrecognized shell commands and unsupported selectors need review.

For a native Expo launcher, put the proxied web command in `scripts.web`.
A package without `scripts.dev` has no default server to check. For processes
such as a recorder or a stdio MCP server, Portless supports
[`"portless": { "proxy": false }`](https://portless.sh/configuration).
Shipshape recognizes this declaration for a checked-in shell launcher under
`scripts/` or a TypeScript MCP process. It still checks a known web command
and any separate root `web` or `dev:*` launchers. Do not use this declaration
for HTTP servers. A pass verifies the declarations only. Test the local route,
TLS, callbacks and service health in the project's normal verification flow.
