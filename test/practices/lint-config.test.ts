import { describe, expect, it } from "vitest";
import { inspectLintConfig, resolvePath } from "@/practices/lint-config";

describe("Oxforge lint config helpers", () => {
  it("resolves repository-local paths without escaping", () => {
    expect(resolvePath(".", "../../outside.json")).toBeNull();
    expect(resolvePath(".", "/outside.json")).toBeNull();
  });

  it("deduplicates config branches and reports bounded traversal", () => {
    const files: Record<string, string | null> = {};

    for (let index = 0; index < 8; index += 1) {
      files[`config${index}.json`] = JSON.stringify({
        extends: [`./config${index + 1}.json`, `./config${index + 1}.json`],
      });
    }

    files["config8.json"] = JSON.stringify({
      extends: ["./node_modules/@aranlucas/oxforge/configs/recommended.json"],
    });

    const graph = inspectLintConfig(files, "config0.json");
    expect(graph.preset).toBe(true);
    expect(graph.uncertain).toBe(false);

    const limited = inspectLintConfig(files, "config0.json", new Set(), { remaining: 3 });
    expect(limited.uncertain).toBe(true);
  });

  it("reports absent configs as missing and keeps malformed configs uncertain", () => {
    expect(inspectLintConfig({}, "missing.json").missing).toBe(true);
    expect(inspectLintConfig({ "config.json": "{broken" }, "config.json").uncertain).toBe(true);
  });
});
