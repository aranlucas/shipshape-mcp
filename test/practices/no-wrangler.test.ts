import { describe, expect, it } from "vitest";
import { runCheck } from "@/practices/checks";
import { CheckSchema } from "@/practices/schema";
import { makeSnapshot, type SnapshotOptions } from "@test/helpers/snapshot";

const check = CheckSchema.parse({ type: "cloudflare-cf-cli" });

function inspect(files: NonNullable<SnapshotOptions["files"]>, options: SnapshotOptions = {}) {
  return runCheck(check, makeSnapshot({ paths: Object.keys(files), files, ...options }), {});
}

function script(command: string): string {
  return JSON.stringify({ scripts: { deploy: command } });
}

describe("Wrangler absence policy", () => {
  it.each([
    'test "v$(node -p \'require("./package.json").version\')" = "$TAG"',
    'if [[ "$(git rev-parse "$TAG^{commit}")" != "$(git rev-parse HEAD)" ]]; then exit 1; fi',
    'node "$(dirname "$(node -p \'require.resolve("core/package.json", {paths:[require.resolve("@test/web")]})\')")/cli.js" install chromium',
    'node "$(node -p \'const { createRequire } = require("node:module"); const { resolve } = require("node:path"); const engine = createRequire(require.resolve("app")); resolve(engine.resolve("core/package.json"), "../cli.js")\')" install',
    'cf d1 raw demo --local --sql "$(cat scripts/seed.sql)"',
    'mkdir -p "$(dirname "$out")"',
    'sha="$(sha256sum "$dir/file" | cut -d \' \' -f 1)"',
    'if [[ ! "$TAG" =~ ^v(0|[1-9][0-9]*)$ ]]; then exit 1; fi',
    "if (( ${#count} > 2 || count >= 90 )); then exit 1; fi",
    "remaining=$((30 - ($(date +%s) - STARTED)))",
    "node --input-type=module <<'JS'\nconst tag = `v${version}`;\nJS\n",
    'image() {\n  cli list --json\n}\nbefore="$(image)"',
    'printf "### [%s](%s)" \\\n "$tag" "$(git rev-parse HEAD)"',
    'echo "DEADLINE=$(($(date +%s) + 30))" >> "$GITHUB_ENV"',
    'tool="$(find "$SDK/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)/apksigner"\ncerts="$("$tool" verify --print-certs "$APK" | grep \'certificate SHA-256 digest\' | awk \'{print $NF}\' | sort -u)"',
  ])("inspects bounded metadata in data positions: %s", (command) => {
    expect(inspect({ "package.json": script(command) }).state).toBe("pass");
    expect(inspect({ "package.json": script(command + "\nwrangler deploy") }).state).toBe("fail");
  });

  it.each([
    '"$(cat tool)" deploy',
    'echo "$(cat $(get-file))"',
    'exec "$(git rev-parse HEAD)"',
    'out="$(pnpm --version && run)"',
    'echo "$(find . -exec run x)"',
    'node "$(node -p \'require("node:child_process").execSync("run")\')"',
    'node "$(node -p \'require.resolve("wrangler")\')"',
    "node \"$(node -p 'require.resolve(process.env.BIN)')\"",
    'node "$(node -p \'const p = sideEffect(); require.resolve("path")\')"',
    'node "$(node -p \'require.resolve("path"\')"',
    'echo "$(sha256sum "$path" | sh)"',
    'before="$(image)"',
    'tool="$BIN"\ncerts="$("$tool" verify --print-certs "$APK" | grep \'certificate SHA-256 digest\' | awk \'{print $NF}\' | sort -u)"',
    "node <<JS\nconst x = `command`\nJS",
    "node <<'JS'\nconst x = `command`\nJS\neval command",
  ])("keeps incomplete or executable queries under review: %s", (command) => {
    expect(inspect({ "package.json": script(command) }).state).toBe("unknown");
  });
  it.each<NonNullable<SnapshotOptions["files"]>>([
    {},
    { "package.json": "{}" },
    { "package.json": '{"devDependencies":{"cf":"catalog:"}}' },
    { "package.json": "{}", "cloudflare.config.ts": "throw new Error('never execute')" },
    { "wrangler.toml": "name = 'legacy-config'" },
    { "pnpm-lock.yaml": "wrangler: transitive", "README.md": "wrangler deploy" },
  ])(
    "does not require cf or reject configuration/documentation/transitive entries: %j",
    (files) => {
      expect(inspect(files).state).toBe("pass");
    },
  );

  it.each(["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"])(
    "rejects Wrangler in %s of a nested manifest, even alongside cf",
    (section) => {
      expect(
        inspect({
          "package.json": "{}",
          "apps/worker/package.json": JSON.stringify({
            devDependencies: { cf: "1.0.0" },
            [section]: { cf: "1.0.0", wrangler: "^4.0.0" },
          }),
        }),
      ).toMatchObject({ state: "fail", path: "apps/worker/package.json" });
    },
  );

  it("reports a known banned declaration even if its version or scripts are invalid", () => {
    expect(
      inspect({ "package.json": '{"dependencies":{"wrangler":null},"scripts":null}' }).state,
    ).toBe("fail");
  });

  it("rejects npm dependency aliases for Wrangler", () => {
    expect(
      inspect({ "package.json": '{"optionalDependencies":{"deploy-tool":"npm:wrangler@^4"}}' })
        .state,
    ).toBe("fail");
  });

  it("reports a known script invocation even when another script is invalid", () => {
    expect(
      inspect({ "package.json": '{"scripts":{"test":null,"deploy":"wrangler deploy"}}' }).state,
    ).toBe("fail");
  });

  it.each([
    "wrangler deploy",
    "pnpm exec wrangler deploy",
    "pnpm dlx wrangler@4 deploy",
    "yarn exec wrangler dev",
    "npm exec -- wrangler deploy",
    "npx --yes wrangler@4 deploy",
    "bun x wrangler deploy",
    "bunx wrangler deploy",
    "./node_modules/.bin/wrangler deploy",
    '"wrangler" deploy',
    "env CI=1 wrangler deploy",
    "exec wrangler deploy",
    "cf build && wrangler deploy",
    "echo done\nwrangler deploy",
    "if wrangler deploy; then echo done; fi",
    "# deploy\nwrangler deploy",
  ])("rejects explicit commands in any package script: %s", (command) => {
    expect(inspect({ "packages/api/package.json": script(command) })).toMatchObject({
      state: "fail",
      path: "packages/api/package.json",
    });
  });

  it.each([
    "cf deploy",
    "pnpm exec cf build",
    "echo wrangler",
    'echo "avoid wrangler deploy && wrangler dev"',
    "# wrangler deploy\ncf deploy",
    "node scripts/wrangler-report.mjs",
  ])("does not treat comments or arguments as CLI invocations: %s", (command) => {
    expect(inspect({ "package.json": script(command) }).state).toBe("pass");
  });

  it.each([
    "pnpm wrangler deploy",
    "pnpm run wrangler",
    "npx --package wrangler wrangler deploy",
    "pnpm --filter web exec wrangler deploy",
    "bash -c 'wrangler deploy'",
    "eval build",
    "$DEPLOY_COMMAND",
    'echo "$(wrangler deploy)"',
    'echo "`wrangler deploy`"',
    'echo "$($DEPLOY_COMMAND)"',
    "out=`$DEPLOY_COMMAND`",
  ])("preserves review for ambiguous or indirect commands: %s", (command) => {
    expect(inspect({ "package.json": script(command) }).state).toBe("unknown");
  });

  it.each([
    'pr=$(gh pr list --json number)\ngh pr merge "$pr" --squash',
    'echo "$HOME" && version=$(node --version)',
    'sha=$(git rev-parse HEAD) && cf deploy --tag "$sha"',
    String.raw`echo "costs \$(1)"`,
  ])("inspects unquoted command substitutions as ordinary commands: %s", (command) => {
    expect(inspect({ "package.json": script(command) }).state).toBe("pass");
  });

  it.each([
    'node "$(dirname "$package")/cli.js" install chromium',
    'cli="$(dirname "$package")/cli.js"',
    'cp "$archive" "$dir/$(basename "$archive")"',
    'if [ "$(uname -s)/$(uname -m)" = "Linux/aarch64" ]; then echo ready; fi',
    'test "$(uname -m)" = aarch64',
    'printf "%s" "$(date +%s)"',
    'echo "head=$(git rev-parse HEAD)"',
    'if [ "$(git rev-parse HEAD^1)" = "$BASE" ]; then cf deploy; fi',
    'HOME="$(mktemp -d "$RUNNER_TEMP/home.XXXXXX")"',
  ])("distinguishes literal metadata arguments from hidden commands: %s", (command) => {
    expect(inspect({ "package.json": script(command) }).state).toBe("pass");
  });

  it.each([
    '"$(basename "$tool")" deploy',
    'exec "$(dirname "$tool")/wrangler" deploy',
    'echo ok && "$(basename "$tool")" deploy',
    'echo "$(dirname "$(echo bin)")"',
    'echo "$(uname -m; wrangler dev)"',
    'echo "$(uname -m)" "$(wrangler whoami)"',
    'echo "$(git rev-parse HEAD)$(wrangler whoami)"',
    'echo "$(date +%s)" | "$(basename "$tool")" deploy',
    'echo "$(date +%s)"\n# a comment\n"$(uname -m)"',
    'echo "$(dirname "$x")$(eval ls)"',
    'output="$(dirname "$x")`wrangler dev`"',
    'echo "$(dirname "$x")" "$(dirname "$x" --exec wrangler)"',
    'echo "$(date +%s)',
    'echo "$(date +%s )"',
  ])(
    "keeps dynamic, executable, nested or incomplete substitutions under review: %s",
    (command) => {
      expect(inspect({ "package.json": script(command) }).state).toBe("unknown");
    },
  );

  it.each([
    'node "$(dirname "$package")/cli.js" && wrangler deploy',
    'echo "$(dirname "$(wrangler deploy)")"',
  ])("still detects direct invocations in and after metadata queries: %s", (command) => {
    expect(inspect({ "package.json": script(command) }).state).toBe("fail");
  });

  it("rejects Wrangler inside an unquoted command substitution", () => {
    expect(inspect({ "package.json": script("url=$(wrangler deploy)") }).state).toBe("fail");
  });

  it("passes the Dependabot auto-merge workflow from the catalog", () => {
    const run = [
      'pr=$(gh pr list --head "$HEAD_BRANCH" --state open --json number,author,headRefOid \\',
      String.raw`  --jq ".[] | select(.author.login == \"app/dependabot\" and .headRefOid == \"$HEAD_SHA\") | .number")`,
      'if [ -z "$pr" ]; then',
      '  echo "No open Dependabot PR at $HEAD_SHA; nothing to merge."',
      "  exit 0",
      "fi",
      'gh pr merge "$pr" --squash --delete-branch --match-head-commit "$HEAD_SHA"',
    ];

    expect(
      inspect({
        ".github/workflows/dependabot-automerge.yml": `jobs:\n  merge:\n    steps:\n      - run: |\n${run.map((line) => `          ${line}`).join("\n")}\n`,
      }).state,
    ).toBe("pass");
  });

  it("checks every script, including aliases not referenced by deploy", () => {
    expect(
      inspect({
        "package.json": JSON.stringify({
          scripts: { deploy: "pnpm deploy:worker", "deploy:worker": "wrangler deploy" },
        }),
      }).state,
    ).toBe("fail");
  });

  it("checks YAML workflow parallel run steps without a root manifest", () => {
    expect(
      inspect({
        ".github/workflows/deploy.yaml":
          "jobs:\n  deploy:\n    steps:\n      - parallel:\n          - run: bunx wrangler deploy\n",
      }),
    ).toMatchObject({ state: "fail", path: ".github/workflows/deploy.yaml" });
  });

  it.each(["v3", "a".repeat(40)])("rejects Wrangler actions pinned to %s", (ref) => {
    expect(
      inspect({
        ".github/workflows/deploy.yml": `jobs:\n  deploy:\n    steps:\n      - uses: cloudflare/wrangler-action@${ref}\n`,
      }).state,
    ).toBe("fail");
  });

  it("inspects composite action run and uses steps", () => {
    expect(
      inspect({
        "tooling/deploy/action.yaml":
          "runs:\n  using: composite\n  steps:\n    - run: pnpm exec wrangler deploy\n",
      }).state,
    ).toBe("fail");
    expect(
      inspect({
        "action.yml":
          "runs:\n  using: composite\n  steps:\n    - uses: cloudflare/wrangler-action@v3\n",
      }).state,
    ).toBe("fail");
  });

  it.each([
    ['id="$(wrangler whoami)"\n# Don\'t cache', "unknown"],
    ["cf deploy\n# `wrangler deploy` is not run here", "pass"],
    ["wrangler deploy\n# Don't cache", "fail"],
  ])("ignores quotes and backticks inside shell comments: %s", (command, state) => {
    expect(inspect({ "package.json": script(command) }).state).toBe(state);
  });

  it("ignores workflow comments and env/with values that are not commands", () => {
    expect(
      inspect({
        ".github/workflows/deploy.yml":
          "# uses: cloudflare/wrangler-action@v3\nenv:\n  run: wrangler deploy\njobs:\n  deploy:\n    steps:\n      - run: cf deploy\n      - uses: actions/checkout@v6\n        with:\n          run: wrangler deploy\n",
      }).state,
    ).toBe("pass");
  });

  it("checks local reusable workflows through the existing repository scan", () => {
    const caller = {
      ".github/workflows/ci.yml": "jobs:\n  test:\n    uses: ./.github/workflows/test.yaml\n",
    };

    const path = ".github/workflows/test.yaml";
    const run = "on: workflow_call\njobs:\n  local:\n    steps:\n      - run: ";

    expect(inspect({ ...caller, [path]: run + "cf build" }).state).toBe("pass");
    expect(inspect({ ...caller, [path]: run + "wrangler deploy" })).toMatchObject({
      state: "fail",
      path,
    });
    expect(inspect(caller).state).toBe("unknown");
    expect(inspect({ ...caller, [path]: { error: "HTTP 403" } }).state).toBe("unknown");
    expect(inspect({ ...caller, [path]: run + "cf build" }, { truncated: true }).state).toBe(
      "unknown",
    );
  });

  it("keeps a remote call inside a local workflow under review", () => {
    const path = ".github/workflows/deploy.yml";

    expect(
      inspect({
        ".github/workflows/ci.yml": "jobs:\n  a:\n    uses: ./" + path,
        [path]: "jobs:\n  b:\n    uses: org/other/.github/workflows/b.yml@main",
      }),
    ).toMatchObject({ state: "unknown", path });
  });

  it("does not let job.uses mask an explicit local invocation", () => {
    expect(
      inspect({
        ".github/workflows/ci.yml":
          "jobs:\n  a:\n    uses: ./.github/workflows/unit.yml\n    steps:\n      - run: wrangler dev",
        ".github/workflows/unit.yml": "jobs:\n  b:\n    steps:\n      - run: cf build",
      }).state,
    ).toBe("fail");
  });

  it.each([
    "./.github/workflows/ci.yml",
    "./.github/workflows/test.yml@another-ref",
    "./.github/workflows/sub/test.yml",
    "./examples/test.yml",
    "./.github/workflows/../test.yml",
  ])("keeps unresolved calls unknown: %s", (uses) => {
    expect(
      inspect({
        ".github/workflows/ci.yml": "jobs:\n  check:\n    uses: " + uses,
        ".github/workflows/test.yml": "jobs:\n  test:\n    steps:\n      - run: cf deploy",
      }).state,
    ).toBe("unknown");
  });

  it("keeps reusable workflow implementations unknown", () => {
    expect(
      inspect({
        ".github/workflows/deploy.yml":
          "jobs:\n  deploy:\n    uses: octo/shared/.github/workflows/deploy.yml@main\n",
      }).state,
    ).toBe("unknown");
  });

  it.each<NonNullable<SnapshotOptions["files"]>>([
    { "package.json": "{" },
    { "package.json": '{"scripts":null}' },
    { "package.json": '{"optionalDependencies":[]}' },
    { "package.json": { error: "HTTP 403" } },
    { ".github/workflows/deploy.yml": "jobs: [" },
    { "action.yml": "null" },
  ])("keeps unreadable and invalid evidence unknown: %j", (files) => {
    expect(inspect(files).state).toBe("unknown");
  });

  it("keeps absent content and incomplete inventories unknown", () => {
    expect(inspect({}, { paths: ["package.json"] }).state).toBe("unknown");
    expect(inspect({}, { tree: null }).state).toBe("unknown");
    expect(inspect({ "package.json": "{}" }, { truncated: true }).state).toBe("unknown");
  });

  it("prioritizes observed violations over unavailable files and truncated inventories", () => {
    expect(
      inspect(
        {
          "package.json": { error: "HTTP 403" },
          "packages/worker/package.json": script("wrangler deploy"),
        },
        { truncated: true },
      ),
    ).toMatchObject({ state: "fail", path: "packages/worker/package.json" });
  });

  it("uses a strict repository-wide definition without the old directory option", () => {
    expect(CheckSchema.safeParse({ type: "cloudflare-cf-cli", directory: "." }).success).toBe(
      false,
    );
  });
});
