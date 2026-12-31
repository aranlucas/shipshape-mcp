import { describe, expect, it } from "vitest";
import { applies } from "@/practices/applies";
import { snapshotInputs } from "@/practices/check-inputs";
import { runCheck } from "@/practices/checks";
import { CheckSchema, type Practice } from "@/practices/schema";
import { makeSnapshot, snapshotRepository } from "@test/helpers/snapshot";

const check = CheckSchema.parse({ type: "cloudflare-public-assets" });
const config = "cloudflare.config.ts";
const asset = "public/model/vehicle.glb";
const limit = 25 * 1024 * 1024;

const practice: Practice = {
  version: 1,
  id: check.type,
  title: "Workers assets",
  summary: "Check tracked file sizes",
  kind: "files",
  appliesTo: {
    include: ["*"],
    exclude: [],
    archived: false,
    forks: false,
    hasCloudflarePublicAssets: true,
  },
  checks: [check],
};

function eligible(paths: string[]) {
  return applies(practice, snapshotRepository, makeSnapshot({ paths }));
}

describe("Cloudflare public assets", () => {
  it("applies only to a public directory alongside a Workers config", () => {
    expect(eligible([config, asset])).toBe(true);
    expect(eligible([`app/${config}`, `app/${asset}`])).toBe(true);
    expect(eligible([config, `docs/${asset}`, "publicity/file", "notpublic/file"])).toBe(false);
    expect(eligible([`web/${config}`, `worker/${asset}`, asset])).toBe(false);
    expect(eligible([config, "model/source.blend", "public"])).toBe(false);
    expect(eligible([`${config}.bak`, asset])).toBe(false);
  });

  it("uses individual uncompressed sizes, including empty files and the exact limit", () => {
    const sizes = new Map([
      [asset, limit],
      ["public/video.mp4", limit],
      ["public/.keep", 0],
      ["model/source.blend", limit + 1],
    ]);

    const snapshot = makeSnapshot({ paths: [config, ...sizes.keys()], sizes });

    expect(runCheck(check, snapshot, {})).toMatchObject({
      state: "pass",
      detail: "Checked 3 tracked public files.",
    });
  });

  it("reports the offending file in another app even with incomplete earlier evidence", () => {
    const path = `apps/garage/${asset}`;

    const snapshot = makeSnapshot({
      paths: [config, asset, "apps/garage/cloudflare.config.ts", path],
      sizes: new Map([[path, limit + 1]]),
      truncated: true,
    });

    expect(applies(practice, snapshotRepository, snapshot)).toBe(true);
    expect(runCheck(check, snapshot, {})).toMatchObject({
      state: "fail",
      path,
      expected: String(limit),
      actual: String(limit + 1),
    });
  });

  it("preserves unknown for absent sizes, truncated trees and missing Git trees", () => {
    const paths = [config, asset];
    const missing = makeSnapshot({ paths, sizes: new Map() });
    const partial = makeSnapshot({ paths, sizes: new Map([[asset, 9]]), truncated: true });
    expect(runCheck(check, missing, {})).toMatchObject({ state: "unknown", path: asset });
    expect(runCheck(check, partial, {}).state).toBe("unknown");

    for (const snapshot of [
      makeSnapshot({ tree: null }),
      makeSnapshot({ paths: [config], truncated: true }),
    ]) {
      expect(applies(practice, snapshotRepository, snapshot)).toBe("unknown");
      expect(runCheck(check, snapshot, {}).state).toBe("unknown");
    }
  });

  it("requests only tree metadata and preserves custom practice filters", () => {
    expect(snapshotInputs([practice], "main")).toMatchObject({
      tree: true,
      files: [],
      settings: false,
    });

    const filtered: Practice = {
      ...practice,
      kind: "settings",
      checks: [CheckSchema.parse({ type: "setting", key: "allow_auto_merge", equals: true })],
    };

    expect(snapshotInputs([filtered], "main")).toMatchObject({
      tree: true,
      files: [],
      settings: true,
    });
    expect(CheckSchema.safeParse({ type: check.type, limit: 9 }).success).toBe(false);
  });
});
