Every tracked package.json, including the repository root and nested packages,
must declare a non-empty scripts.test that runs Vitest. Use `"test": "vitest run"`
and install Vitest using the repository's package manager.

Direct Vitest commands and npm, pnpm, Yarn, and Bun executable runners are
supported, including Vitest options. Bun projects can use
`bun --env-file=.env.example run --bun vitest run --configLoader=native`.
A package script named `vitest` can shadow a Bun, pnpm or Yarn shortcut.
Use an explicit binary runner if the name is ambiguous. Help, version, list
and initialization commands do not run tests.

The evaluator follows up to eight local `run` aliases and pnpm `test:*`
shortcuts. It also recognizes up to eight declared preparation scripts joined
with `&&` before the final command. It checks their bodies for simple Vite
build, TypeScript, Oxlint, Oxfmt check or Knip commands. Missing targets,
cycles, watch processes in setup, workspace selection, fallback commands
and other shell flow require review. No repository code is executed.

All tracked manifests are checked regardless of language, directory, or private
status. A repository with no manifests passes. Unreadable or malformed JSON,
truncated trees, and read-budget limits remain unknown unless a known manifest
fails. No manifest is silently excluded as generated, vendor, or fixture content.
