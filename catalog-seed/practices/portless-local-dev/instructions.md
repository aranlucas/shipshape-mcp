Install `portless` as a dev dependency using the repository's package manager.
Make it the default `dev` command: for example, `portless run next dev` or
`portless run vite`. Keep one default local development path; replace redundant
backup dev scripts and wrapper scripts when the underlying tool can run directly.
Preserve preparation steps that the application actually needs.

The `portless-dev` check reads `package.json` at the evaluated commit. It
recognizes Next.js, Vite, Astro, Nuxt, React Router, CodeIgniter’s
`php spark serve`, cf and Wrangler development servers. It follows local
executable runners, `exec` and up to eight simple package-script aliases.
Use `--name` for a local hostname or `--app-port` with a port from 1 to 65535
before the server command. A default web server without Portless or a
Portless command without a local dev dependency fails. A Portless script
under a different name does not satisfy the default `dev` requirement.

The check can follow up to eight declared preparation scripts joined with
`&&` before the server. For example, `pnpm run build:apps && portless run vite`
works when `build:apps` runs `vite build`. The evaluator checks the script body.
A name such as `build` alone provides no evidence that the command finishes.

Packages without `scripts.dev` pass with an explicit no-server diagnostic.
Libraries do not need an invented dev server. Custom commands, native/mobile
servers, watch processes in setup, remote runners and unsupported flags require review.
Approve native exceptions through `appliesTo.exclude`. For monorepos, add checks
with `directory` set to each web package; each checked directory must declare its
own Portless dev dependency. The default check inspects the root package only.
Unreadable or malformed manifests remain unknown. No repository code is executed;
a pass establishes declarations, not working DNS, HTTPS or a successful server start.
