import { describe, expect, it } from "vitest";
import { runCheck } from "@/practices/checks";
import { snapshotInputs } from "@/practices/check-inputs";
import { CheckSchema, type Practice } from "@/practices/schema";
import { makeSnapshot, type SnapshotOptions, type SnapshotValue } from "@test/helpers/snapshot";

const check = CheckSchema.parse({ type: "package-manager-lock" });
const pin = { packageManager: "pnpm@12.30.1" };

function inspect(manifest: SnapshotValue, paths: string[], options: SnapshotOptions = {}) {
  const snapshot = makeSnapshot({
    paths: ["package.json", ...paths],
    files: { "package.json": JSON.stringify(manifest) },
    ...options,
  });

  return runCheck(check, snapshot, {});
}

describe("package manager pins and lockfiles", () => {
  it("only requests the root manifest and a tree", () => {
    const practice: Practice = {
      version: 1,
      id: "locked",
      title: "Locked",
      summary: "Locked dependencies",
      kind: "files",
      appliesTo: { include: ["*"], exclude: [], archived: false, forks: false },
      checks: [check],
    };

    expect(snapshotInputs([practice], "main")).toMatchObject({
      tree: true,
      files: ["package.json"],
    });
  });

  it.each([
    ["pnpm@12.30.1", "pnpm-lock.yaml"],
    ["pnpm@12.30.1+sha512.123abc", "pnpm-lock.yaml"],
    ["bun@1.5.0", "bun.lock"],
    ["bun@1.0.0", "bun.lockb"],
    ["bun@1.5.0-beta.3", "bun.lock"],
  ])("accepts %s and %s without reading the lockfile", (packageManager, path) => {
    expect(
      inspect({ packageManager }, [path, "apps/app/package.json", "apps/app/yarn.lock"]),
    ).toMatchObject({ state: "pass", path });
  });

  it("supports a precise devEngines declaration", () => {
    const devEngines = { packageManager: { name: "pnpm", version: "12.30.1" } };

    expect(inspect({ devEngines }, ["pnpm-lock.yaml"]).state).toBe("pass");
    expect(inspect({ devEngines, packageManager: "bun@1.5.0" }, ["bun.lock"]).state).toBe("fail");
    expect(inspect({ devEngines, packageManager: "pnpm@11.1.1" }, ["pnpm-lock.yaml"]).state).toBe(
      "fail",
    );
  });

  it.each([
    "pnpm",
    "pnpm@latest",
    "pnpm@^12.1.0",
    "pnpm@1.2",
    "pnpm@1.2.3@4",
    "npm@11.0.0",
    "pnpm@01.2.3",
    "pnpm@1.2.3+",
    "pnpm@1.2.3-01",
    "pnpm@1.2.3-foo_bar",
    "pnpm@1.2.3+bad..hash",
    "pnpm@1.2.3\n",
  ])("rejects %s", (packageManager) => {
    expect(inspect({ packageManager }, ["pnpm-lock.yaml"])).toMatchObject({
      state: "fail",
      path: "package.json",
    });
  });

  it("keeps declaration and manifest errors separate from lockfile absence", () => {
    expect(inspect({}, ["pnpm-lock.yaml"]).state).toBe("fail");
    expect(
      inspect({ devEngines: { packageManager: { name: "pnpm", version: "^12" } } }, [
        "pnpm-lock.yaml",
      ]).state,
    ).toBe("fail");
    expect(inspect({ devEngines: { packageManager: ["pnpm"] } }, ["pnpm-lock.yaml"]).state).toBe(
      "unknown",
    );
    const result = inspect({ packageManager: "pnpm@invalid-private-value" }, ["pnpm-lock.yaml"]);

    expect(result.state).toBe("fail");
    expect(JSON.stringify(result)).not.toContain("invalid-private-value");
  });

  it("distinguishes a missing file from a conflicting manager", () => {
    expect(inspect(pin, ["other/pnpm-lock.yaml"])).toMatchObject({
      state: "fail",
      path: "pnpm-lock.yaml",
      pathMissing: true,
    });
    expect(inspect(pin, ["bun.lock"])).toMatchObject({ state: "fail", path: "bun.lock" });
    expect(inspect(pin, ["pnpm-lock.yaml", "yarn.lock"])).toMatchObject({
      state: "fail",
      path: "yarn.lock",
    });
    expect(inspect({ packageManager: "bun@1.5.0" }, ["bun.lock", "bun.lockb"])).toMatchObject({
      state: "fail",
      path: "bun.lockb",
    });
  });

  it("keeps missing evidence unknown without masking observed conflicts", () => {
    expect(inspect(pin, [], { tree: null }).state).toBe("unknown");
    expect(inspect(pin, [], { truncated: true }).state).toBe("unknown");
    expect(inspect(pin, ["pnpm-lock.yaml"], { files: {} }).state).toBe("unknown");
    expect(inspect(pin, [], { files: { "package.json": "{" } }).state).toBe("unknown");
    expect(inspect(pin, ["package-lock.json"], { truncated: true }).state).toBe("fail");
    expect(inspect(pin, [], { paths: [], files: {} })).toMatchObject({
      state: "fail",
      pathMissing: true,
    });
  });
});
