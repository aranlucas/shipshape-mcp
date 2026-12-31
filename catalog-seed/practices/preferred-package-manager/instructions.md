Pin an exact pnpm or Bun version in the root `package.json`, for example
`"packageManager": "pnpm@12.30.1"` or `"packageManager": "bun@1.5.0"`.
A `devEngines.packageManager` object with a name and exact version also works.
Keep the matching root lockfile in Git (`pnpm-lock.yaml` or `bun.lock`, with
`bun.lockb` supported for older projects). Remove competing root lockfiles.
Nested workspaces can share their root lockfile. Shipshape checks the tracked
paths without downloading lockfiles or installing dependencies. Use a frozen
install in CI to verify the contents.

Preserve dependency versions when migrating npm lockfiles. Replace explicit
npm and npx commands in package scripts, workflows and composite actions.
Dependabot still uses the npm ecosystem identifier for pnpm and Bun.
Registry URLs and explanatory prose are allowed.
