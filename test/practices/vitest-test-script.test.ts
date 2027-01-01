import { describe, expect, it } from "vitest";
import { runCheck } from "@/practices/checks";
import { checkLabel, CheckSchema } from "@/practices/schema";
import { makeSnapshot } from "@test/helpers/snapshot";
import type { SnapshotOptions, SnapshotValue } from "@test/helpers/snapshot";

const check = CheckSchema.parse({ type: "vitest-test-script" });

const invalidManifests: SnapshotValue[] = [
  {},
  { scripts: {} },
  { scripts: { test: "" } },
  { scripts: { test: 42 } },
];

function inspect(manifest: SnapshotValue, options: SnapshotOptions = {}) {
  return runCheck(
    check,
    makeSnapshot({
      paths: ["package.json"],
      files: { "package.json": JSON.stringify(manifest) },
      ...options,
    }),
    {},
  );
}

describe("Vitest test scripts", () => {
  it.each([
    "pnpm -r test",
    "pnpm --recursive run test",
    "pnpm -r run test:run",
    "vitest run && vitest run --config vitest.web.ts && pnpm --filter @demo/web test",
    "pnpm build && pnpm run test:built",
  ])("requires the declared workspace targets to reach Vitest for %s", (test) => {
    const scripts = { test, build: "pnpm -r build", "test:built": "pnpm -r test && vitest run" };

    const files = {
      "package.json": JSON.stringify({ scripts }),
      "pnpm-workspace.yaml": "packages: [apps/*, shared]",
      "apps/web/package.json": JSON.stringify({
        name: "@demo/web",
        scripts: {
          test: "vitest run",
          build: "tsc && cp web/index.html dist/",
          "test:run": "pnpm test",
        },
      }),
      "shared/package.json": JSON.stringify({
        name: "shared",
        scripts: { test: "vitest run", build: "tsc", "test:run": "vitest run" },
      }),
    };

    const snapshot = makeSnapshot({ paths: Object.keys(files), files });

    expect(runCheck(check, snapshot, {}).state).toBe("pass");
    snapshot.files.set(
      "apps/web/package.json",
      JSON.stringify({ name: "@demo/web", scripts: { test: "jest" } }),
    );
    expect(runCheck(check, snapshot, {})).toMatchObject({
      state: "fail",
      path: "apps/web/package.json",
    });
  });

  it.each([
    ["pnpm -r test", "packages: [other/*]"],
    ["pnpm -r test", "packages: [apps/*, '!apps/web']"],
    ["pnpm -r test", "packages: [apps/*]\nincludeWorkspaceRoot: true"],
    ["pnpm --filter missing test", "packages: [apps/*]"],
    ["pnpm -r run test:missing", "packages: [apps/*]"],
    ["pnpm -r run test:help", "packages: [apps/*]"],
    ["pnpm build && vitest run", "packages: [apps/*]"],
    ["vitest run --watch && pnpm -r test", "packages: [apps/*]"],
    ["vitest run --help && pnpm -r test", "packages: [apps/*]"],
  ])("keeps uncertain workspace calls under review for %s with %s", (test, yaml) => {
    const files = {
      "package.json": JSON.stringify({ scripts: { test, build: "pnpm -r build" } }),
      "pnpm-workspace.yaml": yaml,
      "apps/web/package.json": JSON.stringify({
        name: "web",
        scripts: { test: "vitest run", "test:help": "vitest --help", build: "tsc --watch" },
      }),
    };

    expect(runCheck(check, makeSnapshot({ paths: Object.keys(files), files }), {}).state).toBe(
      "unknown",
    );
  });

  it("checks the CSS generation command before trusting its alias", () => {
    const scripts = {
      test: "pnpm css:build && pnpm test:app",
      "test:app": "vitest run",
      "css:build": 'cn build --content "{src,app}/**/*.tsx" -o lib/classes.ts -q',
    };

    expect(inspect({ scripts }).state).toBe("pass");
    scripts["css:build"] += " --watch";
    expect(inspect({ scripts }).state).toBe("unknown");
  });

  it.each([
    "vitest",
    "vitest run",
    "vitest run --coverage --project=node",
    "pnpm vitest run",
    "pnpm exec vitest run",
    "npx vitest run",
    "npx --no-install vitest run",
    "npm exec -- vitest run",
    "yarn vitest run",
    "yarn exec vitest run",
    "bunx vitest run",
    "bun x vitest run",
    "bun run --bun vitest run",
    "bun --env-file=.env.example run --bun vitest run --configLoader=native",
    "bun --env-file=../../.env.example run --bun vitest run --configLoader=native --root ../.. --config vitest.config.ts packages/db/test",
  ])("accepts direct Vitest execution: %s", (test) => {
    expect(inspect({ scripts: { test } }).state).toBe("pass");
  });

  it.each(invalidManifests)("requires a non-empty test script: %j", (manifest) => {
    expect(inspect(manifest)).toMatchObject({ state: "fail", path: "package.json" });
  });

  it.each([
    "jest",
    "echo vitest",
    "vitest-other run",
    "vitest --help",
    "vitest --version",
    "vitest -v",
    "vitest list",
    "vitest init browser",
    "bun --env-file=.env.example run --bun vitest --help",
    "bun run --bun vitest list",
  ])("does not credit another command or information-only invocation: %s", (test) => {
    expect(inspect({ scripts: { test } }).state).toBe("fail");
  });

  it.each([
    "pnpm run test:unit",
    "bun --env-file=$ENV run --bun vitest run",
    "bun run --bun vitest run || true",
    "bun --env-file=.env run --bun vitest run && echo done",
    "bun run --bun echo vitest run",
    "pnpm exec vitest run\nfalse",
    "vitest run\necho done",
    "node scripts/test.mjs",
    "echo 'vitest run'",
    "vitest run || true",
    "false && vitest run",
    "vitest run; true",
    "env CI=1 vitest run",
    "vitest run --config 'vitest.config.ts'",
  ])("leaves indirect or complex scripts for review: %s", (test) => {
    expect(inspect({ scripts: { test } }).state).toBe("unknown");
  });

  it.each([
    "pnpm run test:unit",
    "pnpm test:unit",
    "yarn run test:unit",
    "bun run test:unit",
    "npm run test:unit",
    "pnpm run build:apps && pnpm run test:unit",
    "pnpm lint && pnpm typecheck && pnpm format:check && pnpm test:unit",
  ])("follows local scripts through finite preparation steps: %s", (test) => {
    const scripts = {
      test,
      "test:unit": "pnpm run unit",
      unit: "vitest run --project worker",
      "build:apps": "vite build --config vite.apps.config.ts",
      lint: "oxlint && knip",
      typecheck: "tsc -p tsconfig.json --noEmit",
      "format:check": "oxfmt --check",
    };

    expect(inspect({ scripts }).state).toBe("pass");
  });

  it.each([
    "pnpm run missing",
    "pnpm run test",
    "pnpm run cycle",
    "pnpm run ignored",
    "pnpm run constructor",
    "pnpm run test:unit -- --help",
    "pnpm run prepare && vitest run",
    "pnpm run watch && vitest run",
    "pnpm run unknown && vitest run",
    "pnpm run test:unit || true",
    "pnpm run test:unit && true",
    "pnpm run test:unit\ntrue",
    "pnpm vitest run",
    "yarn vitest",
    "pnpm exec",
  ])("leaves ambiguous and shadowed package commands for review: %s", (test) => {
    const scripts = {
      test,
      "test:unit": "vitest run",
      cycle: "npm run test",
      ignored: 42,
      prepare: "echo ok && exit 1",
      watch: "tsc --watch",
      vitest: "echo skipped",
      exec: "vitest run",
    };

    expect(inspect({ scripts }).state).toBe("unknown");
  });

  it("limits alias depth and the number of preparatory steps", () => {
    const aliases = Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => ["t" + i, "pnpm run t" + (i + 1)]),
    );

    const scripts = { ...aliases, t8: "vitest run", lint: "oxlint" };

    expect(inspect({ scripts: { ...scripts, test: "pnpm run t1" } }).state).toBe("pass");
    expect(inspect({ scripts: { ...scripts, test: "pnpm run t0" } }).state).toBe("unknown");
    const test = "pnpm lint && ".repeat(9) + "vitest run";

    expect(inspect({ scripts: { ...scripts, test } }).state).toBe("unknown");
  });

  it("keeps explicit binary runs separate from package-script aliases", () => {
    const scripts = { test: "pnpm exec vitest run", vitest: "echo ignored" };
    expect(inspect({ scripts }).state).toBe("pass");
    expect(inspect({ scripts: { test: "pnpm run unit", unit: "vitest --version" } }).state).toBe(
      "fail",
    );
    expect(inspect({ scripts: { test: "pnpm run unit", unit: "jest" } }).state).toBe("fail");
  });

  it("keeps a shadowing package script under review", () => {
    const scripts = { test: "bun run --bun vitest run", vitest: "echo skipped" };

    expect(inspect({ scripts }).state).toBe("unknown");
  });

  it("checks nested packages even without a root manifest or JavaScript language", () => {
    const snapshot = makeSnapshot({
      paths: ["packages/core/package.json", "fixtures/example/package.json"],
      files: {
        "packages/core/package.json": '{"scripts":{"test":"vitest run"}}',
        "fixtures/example/package.json": "{}",
      },
    });

    snapshot.repo = { ...snapshot.repo, language: "Rust" };
    expect(runCheck(check, snapshot, {})).toMatchObject({
      state: "fail",
      path: "fixtures/example/package.json",
    });
  });

  it("requires every manifest to pass and ignores other JSON filenames", () => {
    expect(
      inspect(
        {},
        {
          paths: ["package.json", "packages/core/package.json", "not-package.json"],
          files: {
            "package.json": '{"scripts":{"test":"vitest run"}}',
            "packages/core/package.json": '{"scripts":{"test":"vitest"}}',
            "not-package.json": "{}",
          },
        },
      ).state,
    ).toBe("pass");
  });

  it("preserves unknown for unavailable inventories, missing reads and invalid JSON", () => {
    expect(inspect({}, { tree: null }).state).toBe("unknown");
    expect(inspect({ scripts: { test: "vitest" } }, { truncated: true }).state).toBe("unknown");

    const unavailableFiles: SnapshotOptions["files"][] = [
      {},
      { "package.json": { error: "HTTP 403" } },
      { "package.json": { error: "Read budget exceeded" } },
      { "package.json": "{" },
    ];

    for (const files of unavailableFiles) {
      expect(inspect({}, { files }).state).toBe("unknown");
    }
  });

  it("reports known failures despite unreadable files and a truncated tree", () => {
    expect(
      inspect(
        {},
        {
          paths: ["package.json", "packages/core/package.json"],
          files: {
            "package.json": { error: "HTTP 403" },
            "packages/core/package.json": "{}",
          },
          truncated: true,
        },
      ),
    ).toMatchObject({ state: "fail", path: "packages/core/package.json" });
  });

  it("passes a complete inventory without manifests and labels the rule", () => {
    expect(runCheck(check, makeSnapshot(), {}).state).toBe("pass");
    expect(checkLabel(check)).toBe("Every package.json has a test script that runs Vitest");
  });
});
