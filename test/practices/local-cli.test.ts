import { describe, expect, it } from "vitest";
import { runCheck } from "@/practices/checks";
import { CheckSchema } from "@/practices/schema";
import { makeSnapshot, type SnapshotOptions, type SnapshotValue } from "@test/helpers/snapshot";

function evaluate(manifest: SnapshotValue, options: SnapshotOptions = {}, directory = ".") {
  const path = directory === "." ? "package.json" : `${directory}/package.json`;

  return runCheck(
    CheckSchema.parse({ type: "portless-dev", directory }),
    makeSnapshot({ paths: [path], files: { [path]: JSON.stringify(manifest) }, ...options }),
    {},
  );
}

const portless = { portless: "^0.15.8" };

describe("local launchers", () => {
  it.each([
    "portless run php -S 127.0.0.1:8000 -t public",
    "portless run --port-var MY_PORT --app-port 8080 node --watch --env-file-if-exists=.env src/main.ts",
    "portless run --app-port 9000 -- bun --env-file=../../.env --watch ./src/index.ts",
    "portless run --name app -- bun --env-file=../../.env --bun run next dev",
    "portless run cargo run --bin api",
    "portless run eve dev",
    'ORIGIN=https://app.localhost DATA_DIR="$PWD/data" varlock run --inject vars -- portless run go run ./cmd/api',
  ])("checks an explicit server under the proxy: %s", (dev) => {
    expect(evaluate({ scripts: { dev }, devDependencies: portless }).state).toBe("pass");
    expect(evaluate({ scripts: { dev } }).state).toBe("fail");
  });

  it.each([
    "portless run --port-var X --port-var Y vite",
    "portless run --port-var 1BAD vite",
    "portless run --port-var foo/bar vite",
    "portless run -- echo vite",
    "portless run pnpm start",
    "portless run node -e hello",
    "portless run cargo run --help",
    "portless run expo start",
    "PORTLESS=0 portless run vite",
    "ORIGIN=$(foo) portless run vite",
    'concurrently "portless run vite" "pnpm nope"',
    'concurrently "portless run vite" "node $(get)"',
    'concurrently "portless run vite" "echo bad" && true',
    'pnpm run "/^dev:.*$/"',
  ])("rejects missing, dynamic or ambiguous evidence: %s", (dev) => {
    expect(evaluate({ scripts: { dev }, devDependencies: portless }).state).toBe("unknown");
  });

  it("resolves the actual body inside the proxy", () => {
    const manifest = { devDependencies: portless };
    const dev = "portless run pnpm start";
    expect(evaluate({ ...manifest, scripts: { dev, start: "node server.ts" } }).state).toBe("pass");
    expect(evaluate({ ...manifest, scripts: { dev, start: "echo node server.ts" } }).state).toBe(
      "unknown",
    );
  });

  it("checks each concurrent task and pairs an asset watcher with a web server", () => {
    const scripts = {
      dev: 'NODE_ENV=development concurrently "pnpm watch" "varlock run --inject vars -- portless run cf dev"',
      watch: "NODE_ENV=development vite build --config vite.views.ts --watch",
    };

    expect(evaluate({ scripts, devDependencies: portless }).state).toBe("pass");
    expect(
      evaluate({ scripts: { ...scripts, watch: "vite" }, devDependencies: portless }).state,
    ).toBe("fail");
    expect(
      evaluate({
        scripts: { ...scripts, dev: 'concurrently "pnpm watch" "pnpm watch"' },
        devDependencies: portless,
      }).state,
    ).toBe("unknown");
  });

  it("recognizes the separately launched web app in a native project", () => {
    const dev = "expo-agent-cli start";

    for (const [web, state] of [
      ["portless run expo start --web", "pass"],
      ["expo start --web", "fail"],
      ["unknown", "unknown"],
    ]) {
      expect(evaluate({ scripts: { dev, web }, devDependencies: portless }).state).toBe(state);
    }
  });

  it("requires a checked-in process, an explicit typed declaration and no overriding config", () => {
    const worker = {
      scripts: { dev: "varlock run --inject vars -- ./scripts/record.sh" },
      portless: { proxy: false },
    };

    const paths = ["package.json", "scripts/record.sh"];
    const result = evaluate(worker, { paths });
    expect(result.state).toBe("pass");
    expect(result.detail).toContain("proxy=false");
    expect(evaluate(worker).state).toBe("unknown");
    expect(evaluate(worker, { paths, truncated: true }).state).toBe("unknown");
    expect(evaluate(worker, { paths: [...paths, "portless.json"] }).state).toBe("unknown");
    expect(evaluate({ ...worker, portless: { proxy: "false" } }, { paths }).state).toBe("unknown");
    expect(evaluate({ ...worker, scripts: { dev: "vite" } }, { paths }).state).toBe("fail");
    expect(
      evaluate({ ...worker, scripts: { ...worker.scripts, "dev:api": "cf dev" } }, { paths }).state,
    ).toBe("fail");
  });
});

function workspace(dev: string, other = "portless run cf dev", truncated = false) {
  const files = {
    "package.json": JSON.stringify({
      devDependencies: portless,
      workspaces: ["apps/*"],
      scripts: {
        dev,
        "dev:web": "pnpm --dir apps/web dev",
        "dev:api": "pnpm --filter @test/api dev",
      },
    }),
    "pnpm-workspace.yaml": "packages: ['apps/*']",
    "apps/web/package.json": JSON.stringify({
      name: "@test/web",
      scripts: { dev: "portless run vite" },
    }),
    "apps/api/package.json": JSON.stringify({ name: "@test/api", scripts: { dev: other } }),
  };

  return evaluate({}, { paths: Object.keys(files), files, truncated }).state;
}

describe("workspace development", () => {
  it.each([
    'pnpm --parallel --filter "./apps/*" dev',
    "pnpm --parallel --filter ./apps/web --filter ./apps/api run dev",
    'pnpm run "/^dev:(api|web)$/"',
    "bun run --parallel --filter '*' dev",
  ])("verifies all selected children in %s", (dev) => {
    expect(workspace(dev)).toBe("pass");
    expect(workspace(dev, "cf dev")).toBe("fail");
    expect(workspace(dev, "sh start.sh")).toBe("unknown");
    expect(workspace(dev, "portless run cf dev", true)).toBe("unknown");
  });

  it("limits the evidence to exactly selected declared scripts", () => {
    expect(workspace("pnpm --filter @test/web run dev", "vite")).toBe("pass");
    expect(workspace("pnpm --filter @test/api dev", "vite")).toBe("fail");
    expect(workspace("pnpm --filter ./apps/web --filter @test/nope dev")).toBe("unknown");
    expect(workspace("pnpm --filter ./apps/web dev --filter @test/api")).toBe("unknown");
    expect(workspace('pnpm run "/^dev:(web|missing)$/"')).toBe("unknown");
    expect(workspace("pnpm --dir apps/unknown dev")).toBe("unknown");
    expect(workspace("pnpm --filter @test/api dev", "pnpm --filter @test/api dev")).toBe("unknown");
  });
});

describe("Portless local development", () => {
  it.each([
    "portless run next dev",
    "portless run vite",
    "portless run vite --host 0.0.0.0",
    "pnpm exec portless run astro dev",
    "bun x portless run cf dev",
    "exec portless run next dev --port 3000",
    "varlock run -- portless run vite",
    "varlock run --inject vars -- portless run vite",
    "pnpm exec varlock run --inject vars -- portless run cf dev",
    "portless run --name api.example vite dev",
    "portless run --name one --name two vite",
    "portless run --app-port 8080 php spark serve",
    "varlock run --inject vars -- portless run --app-port 8787 cf dev",
    "portless run --name service --app-port 65535 next dev",
  ])("accepts a default server with a local dependency: %s", (dev) => {
    expect(evaluate({ scripts: { dev }, devDependencies: portless }).state).toBe("pass");
  });

  it.each([
    "next dev",
    "vite",
    "pnpm exec vite",
    "astro dev",
    "cf dev",
    "wrangler dev",
    "varlock run --inject vars -- vite",
    "php spark serve",
  ])("fails a default web server bypassing Portless: %s", (dev) => {
    expect(
      evaluate({
        scripts: { dev, "dev:portless": "portless run next dev" },
        devDependencies: portless,
      }).state,
    ).toBe("fail");
  });

  it("requires a local dev dependency rather than a global or production install", () => {
    expect(evaluate({ scripts: { dev: "portless run vite" } }).state).toBe("fail");
    expect(
      evaluate({
        scripts: { dev: "portless run vite" },
        dependencies: portless,
      }).state,
    ).toBe("fail");
  });

  it("resolves default script aliases and detects a shadowed binary", () => {
    expect(
      evaluate({
        scripts: { dev: "pnpm web", web: "portless run next dev" },
        devDependencies: portless,
      }).state,
    ).toBe("pass");
    expect(
      evaluate({
        scripts: { dev: "pnpm web", web: "next dev" },
        devDependencies: portless,
      }).state,
    ).toBe("fail");
    expect(
      evaluate({
        scripts: { dev: "pnpm portless", portless: "vite" },
        devDependencies: portless,
      }).state,
    ).toBe("fail");
  });

  it.each([
    "node scripts/dev.mjs",
    "expo start",
    "echo 'portless run next dev'",
    "prepare && portless run next dev",
    "portless run next dev || next dev",
    "portless run vite\nnext dev",
    "portless --help",
    "portless run next dev --help",
    "portless run vite build",
    "portless run echo ready",
    "portless run --app-port 0 next dev",
    "portless run --app-port 65536 next dev",
    "portless run --app-port 8000 --app-port 8001 vite",
    "portless run --other 8080 vite",
    "portless run --name --help next dev",
    "portless run --name api..dev next dev",
    "portless run --name api --app-port 8080 vite --version",
    "portless run --app-port 8080 php spark migrate",
    "portless run --app-port 8080 php spark serve -h",
    "pnpm dlx portless run vite",
    "PORT=3000 portless run next dev",
  ])("keeps unsupported or non-server commands unknown: %s", (dev) => {
    expect(evaluate({ scripts: { dev }, devDependencies: portless }).state).toBe("unknown");
  });

  it("recognizes a declared Vite build before a Varlock-wrapped Portless server", () => {
    const scripts = {
      dev: "pnpm run build:apps && varlock run --inject vars -- portless run vite",
      "build:apps": "vite build --config vite.apps.config.ts && vite build --mode worker",
    };

    expect(evaluate({ scripts, devDependencies: portless }).state).toBe("pass");
    expect(evaluate({ scripts }).state).toBe("fail");
    expect(
      evaluate({
        scripts: { ...scripts, dev: "pnpm run build:apps && vite dev" },
        devDependencies: portless,
      }).state,
    ).toBe("fail");
  });

  it.each([
    "vite dev",
    "vite build --watch",
    "vite build && next dev",
    "vite build; next dev",
    "pnpm run dev",
    "false",
    "echo ready",
    "tsc -w",
    "tsc --watch=true",
    "vite build || true",
  ])("rejects unproven setup before Portless: %s", (build) => {
    const scripts = { dev: "pnpm build && portless run vite", build };

    expect(evaluate({ scripts, devDependencies: portless }).state).toBe("unknown");
  });

  it("bounds cyclic and deep aliases", () => {
    expect(evaluate({ scripts: { dev: "pnpm dev" } }).state).toBe("unknown");

    const aliases = Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [`s${i}`, `pnpm s${i + 1}`]),
    );

    expect(
      evaluate({
        scripts: { dev: "pnpm s0", ...aliases, s9: "portless run vite" },
        devDependencies: portless,
      }).state,
    ).toBe("unknown");
  });

  it("does not invent development scripts for libraries", () => {
    expect(evaluate({})).toMatchObject({
      state: "pass",
      detail: "No scripts.dev declared; no default web server to check.",
    });
  });

  it("checks the requested workspace directory without using the root dependency", () => {
    expect(
      evaluate(
        { scripts: { dev: "portless run vite" } },
        {
          paths: ["package.json", "apps/web/package.json"],
          files: {
            "package.json": JSON.stringify({ devDependencies: portless }),
            "apps/web/package.json": JSON.stringify({ scripts: { dev: "portless run vite" } }),
          },
        },
        "apps/web",
      ),
    ).toMatchObject({ state: "fail", path: "apps/web/package.json" });
  });
});

describe.each(["portless-dev"] as const)("%s evidence", (type) => {
  it.each<SnapshotOptions["files"]>([
    {},
    { "package.json": { error: "HTTP 403" } },
    { "package.json": "{" },
    { "package.json": "null" },
    { "package.json": '{"scripts":{"dev":false}}' },
  ])("keeps unreadable and malformed manifests unknown: %j", (files) => {
    expect(evaluate({}, { files }).state).toBe("unknown");
  });

  it("distinguishes missing manifests from incomplete inventories", () => {
    expect(evaluate({}, { paths: [], files: {} }).state).toBe("fail");
    expect(evaluate({}, { paths: [], files: {}, truncated: true }).state).toBe("unknown");
  });

  it("rejects unknown options and unsafe paths", () => {
    expect(CheckSchema.safeParse({ type, extra: true }).success).toBe(false);
    expect(CheckSchema.safeParse({ type, directory: "../private" }).success).toBe(false);
  });
});
