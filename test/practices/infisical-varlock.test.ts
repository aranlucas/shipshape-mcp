import { describe, expect, it } from "vitest";
import { applies } from "@/practices/applies";
import { bundledBuiltIns } from "@/practices/built-in";
import { runCheck } from "@/practices/checks";
import { CheckSchema } from "@/practices/schema";
import { makeSnapshot, type SnapshotOptions } from "@test/helpers/snapshot";

const check = CheckSchema.parse({ type: "infisical-varlock" });

const dependencies = { varlock: "catalog:", "@varlock/infisical-plugin": "2.1.3" };

const run = "varlock run --inject vars -- portless run vite";

function manifest(dev = run) {
  return JSON.stringify({ devDependencies: dependencies, scripts: { dev } });
}

const plugin = "# @plugin(@varlock/infisical-plugin)";

const init = `# @initInfisical(
#   projectId=demo,
#   environment=dev,
#   identityId=$IDENTITY
# )`;

const bulk = "# @setValuesBulk(infisicalBulk(), enabled=not($SKIP))";

const schema = [plugin, init, bulk, "# ---", "KEY="].join("\n");

type Files = NonNullable<SnapshotOptions["files"]>;

function inspect(files: Files, options: SnapshotOptions = {}) {
  return runCheck(check, makeSnapshot({ paths: Object.keys(files), files, ...options }), {});
}

function applicable(files: Files, options: SnapshotOptions = {}) {
  const practice = bundledBuiltIns().practices.find((entry) => entry.id === check.type)?.parsed;

  if (!practice?.ok) {
    throw new Error("Missing Infisical practice");
  }

  const snapshot = makeSnapshot({ paths: Object.keys(files), files, ...options });

  return applies(practice.practice, snapshot.repo, snapshot);
}

describe("Infisical with Varlock", () => {
  it.each([
    ["", "# @internal @sensitive", "pass"],
    ["# @defaultSensitive", "# @internal", "pass"],
    ["# @defaultSensitive=false", "# @internal @sensitive", "pass"],
    ["# @defaultSensitive", "# @internal @sensitive(false)", "fail"],
    ["# @defaultSensitive", "# @internal=false", "fail"],
    ["", "# @sensitive", "fail"],
    ["", "# @internal", "fail"],
    ["", "# @internal @sensitive($MODE)", "unknown"],
    ["", "# @internal @internal @sensitive", "unknown"],
  ])("checks credential flags %s %s without retaining content", (defaults, flags, state) => {
    const source = [
      plugin,
      init,
      bulk,
      defaults,
      "# ---",
      "# @internal",
      "INFISICAL_CLIENT_ID=",
      flags,
      "INFISICAL_CLIENT_SECRET=fixture-value-must-never-appear",
    ]
      .filter(Boolean)
      .join("\n");

    const outcome = inspect({ "package.json": manifest(), ".env.schema": source });

    expect(outcome.state).toBe(state);
    expect(JSON.stringify(outcome)).not.toContain("fixture-value-must-never-appear");
  });

  it("requires internal visibility on a declared client ID without requiring a secret", () => {
    const files = { "package.json": manifest() };

    expect(inspect({ ...files, ".env.schema": schema })).toMatchObject({ state: "pass" });
    expect(inspect({ ...files, ".env.schema": schema + "\nINFISICAL_CLIENT_ID=" })).toMatchObject({
      state: "fail",
      path: ".env.schema",
    });
    expect(
      inspect({ ...files, ".env.schema": schema + "\n# @internal\nINFISICAL_CLIENT_ID=" }),
    ).toMatchObject({ state: "pass" });
  });

  it.each<Files>([
    {},
    { "package.json": "{}", ".env": schema, ".env.example": schema },
    { "package.json": '{"dependencies":{"varlock":"1"}}', ".env.schema": "# @sensitive\nKEY=" },
    { ".env.schema": "# @plugin(./custom.mjs)\n# ---\n# @sensitive\nKEY=keychain()" },
    { ".env.schema": '# See @plugin(@varlock/infisical-plugin)\nKEY="infisical()"' },
    { "package.json": '{"scripts":{"test":"echo @varlock/infisical-plugin"}}' },
  ])("does not select unrelated applications, other providers or documentation", (files) => {
    expect(applicable(files)).toBe(false);
  });

  it("finds direct Infisical CLI runs without treating CLI documentation as evidence", () => {
    const docs = {
      "package.json": JSON.stringify({ scripts: { dev: "echo 'infisical run -- vite'" } }),
    };

    const direct = {
      "package.json": JSON.stringify({ scripts: { dev: "infisical run -- vite" } }),
    };

    expect(applicable(docs)).toBe(false);
    expect(applicable(direct)).toBe(true);
    expect(inspect(direct).state).toBe("fail");
  });

  it("selects packages that lost the schema and schemas that lost their packages", () => {
    expect(applicable({ "apps/api/package.json": manifest() })).toBe(true);
    expect(applicable({ "apps/api/.env.schema": schema })).toBe(true);
    expect(inspect({ "apps/api/package.json": manifest() })).toMatchObject({
      state: "fail",
      path: "apps/api/.env.schema",
      pathMissing: true,
    });
    expect(inspect({ ".env.schema": schema }).state).toBe("fail");
  });

  it.each([
    run,
    "pnpm build:ui && varlock run -- node server.js",
    "NODE_ENV=development pnpm exec varlock run --inject vars -- cf dev",
    "varlock run --inject vars --no-redact-stdout -- bun app.ts",
  ])("accepts local startup with %s", (command) => {
    expect(inspect({ "package.json": manifest(command), ".env.schema": schema }).state).toBe(
      "pass",
    );
  });

  it("accepts a nested per-key resolver and a deployment script", () => {
    const files = {
      "package.json": JSON.stringify({
        dependencies,
        scripts: { deploy: "varlock run -- cf deploy" },
      }),
      ".env.schema": [
        plugin,
        init,
        "# ---",
        "KEY=if($SKIP, undefined, fallback(infisical(), undefined))",
      ].join("\n"),
    };

    expect(inspect(files).state).toBe("pass");
  });

  it("accepts standalone projects pinning the plugin in the header", () => {
    const source = schema.replace("infisical-plugin)", "infisical-plugin@2.1.3)");
    expect(applicable({ ".env.schema": source })).toBe(true);
    expect(inspect({ ".env.schema": source }).state).toBe("pass");
  });

  it.each([
    [schema.replace(plugin, "# docs " + plugin), "@plugin"],
    [schema.replace("infisical-plugin)", "infisical-plugin-extra)"), "@plugin"],
    [schema.replace(init, "# @initInfisical()"), "@initInfisical"],
    [schema.replace(bulk, "# load infisicalBulk()"), "Resolve secrets"],
    [schema.replace(bulk, "# @setValuesBulk(infisicalBulk(), enabled=false)"), "Resolve secrets"],
    [schema.replace(bulk, "").replace("KEY=", 'KEY="infisical()"'), "Resolve secrets"],
    [schema.replace(bulk, "").replace("KEY=", "KEY=value # infisical()"), "Resolve secrets"],
  ])("requires active registration, initialization and a resolver", (source, detail) => {
    const result = inspect({ "package.json": manifest(), ".env.schema": source });
    expect(result).toMatchObject({ state: "fail", path: ".env.schema" });
    expect(result.detail).toContain(detail);
  });

  it.each(Object.keys(dependencies))("requires a real declaration of %s", (name) => {
    const other = Object.fromEntries(Object.entries(dependencies).filter(([key]) => key !== name));

    const files = {
      "package.json": JSON.stringify({ dependencies: other, peerDependencies: dependencies }),
      ".env.schema": schema,
    };

    const result = inspect(files);
    expect(result).toMatchObject({ state: "fail", path: "package.json" });
    expect(result.detail).toContain(name);
  });

  it("recognizes ancestor tooling, independent schemas and an explicit shared loadPath", () => {
    const files = {
      "package.json": JSON.stringify({ dependencies, scripts: { dev: "pnpm -r dev" } }),
      ".env.schema": schema,
      "apps/site/package.json": JSON.stringify({
        varlock: { loadPath: "../../" },
        scripts: { dev: run },
      }),
      "apps/api/package.json": JSON.stringify({ scripts: { dev: run } }),
      "apps/api/.env.schema": schema,
      "fixtures/.env.schema": "PORT=1234",
    };

    expect(inspect(files).state).toBe("pass");
    expect(inspect({ ...files, "apps/api/.env.schema": schema.replace(plugin, "") })).toMatchObject(
      {
        state: "fail",
        path: "apps/api/.env.schema",
      },
    );
    expect(
      inspect({ ...files, "apps/api/package.json": '{"scripts":{"dev":"cf dev"}}' }),
    ).toMatchObject({
      state: "fail",
      path: "apps/api/package.json",
    });
  });

  it("follows a loadPath that names the schema file", () => {
    for (const [dev, state] of [
      [run, "pass"],
      ["vite", "fail"],
    ]) {
      expect(
        inspect({
          "apps/site/package.json": JSON.stringify({
            dependencies,
            varlock: { loadPath: "./config/.env.schema" },
            scripts: { dev },
          }),
          "apps/site/config/.env.schema": schema,
        }),
      ).toMatchObject({ state });
    }
  });

  it("does not let a passing sibling mask a missing schema", () => {
    expect(
      inspect({
        "one/package.json": manifest(),
        "one/.env.schema": schema,
        "two/package.json": manifest(),
      }),
    ).toMatchObject({ state: "fail", path: "two/.env.schema", pathMissing: true });
  });

  it("keeps unrelated siblings from supplying another app's dependencies", () => {
    expect(
      inspect({
        "one/package.json": manifest(),
        "one/.env.schema": schema,
        "two/package.json": "{}",
        "two/.env.schema": schema,
      }),
    ).toMatchObject({ state: "fail", path: "two/package.json" });
  });

  it("flags unwrapped direct entry points and leaves indirect wiring for review", () => {
    expect(
      inspect({ "package.json": manifest("portless run next dev"), ".env.schema": schema }).state,
    ).toBe("fail");

    for (const command of [
      "pnpm custom",
      'echo "varlock run -- vite"',
      "varlock run --help",
      "node custom.js",
    ]) {
      expect(inspect({ "package.json": manifest(command), ".env.schema": schema }).state).toBe(
        "unknown",
      );
    }
  });

  it("keeps missing or partial evidence unknown", () => {
    expect(applicable({}, { tree: null })).toBe("unknown");
    expect(applicable({}, { truncated: true })).toBe("unknown");
    expect(applicable({ ".env.schema": { error: "read budget" } })).toBe("unknown");

    const files = { "package.json": manifest(), ".env.schema": schema };

    expect(inspect(files, { truncated: true }).state).toBe("unknown");
    expect(inspect(files, { tree: null }).state).toBe("unknown");
    expect(inspect({ ...files, "package.json": "{!" }).state).toBe("unknown");
    expect(inspect({ ...files, ".env.schema": "# @import(../shared)\n# ---\nKEY=" }).state).toBe(
      "unknown",
    );
    expect(inspect({ ...files, ".env.schema": { error: "read budget" } }).state).toBe("unknown");
    expect(
      inspect({ ...files, ".env.schema": schema.replace(plugin, "# @import(../shared)") }).state,
    ).toBe("unknown");
  });

  it("does not echo source or parser and read errors into stored evidence", () => {
    const marker = "never-return-this";

    for (const source of [schema + marker, "# @initInfisical(\n" + marker, { error: marker }]) {
      const result = inspect({ "package.json": manifest(), ".env.schema": source });
      expect(JSON.stringify(result)).not.toContain(marker);
    }
  });
});
