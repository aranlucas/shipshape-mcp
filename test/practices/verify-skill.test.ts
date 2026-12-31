import { describe, expect, it } from "vitest";
import { runCheck } from "@/practices/checks";
import { CheckSchema } from "@/practices/schema";
import { makeSnapshot, type SnapshotOptions } from "@test/helpers/snapshot";

const check = CheckSchema.parse({ type: "verify-skill" });
const path = ".agents/skills/verify/SKILL.md";
const app = `apps/web/${path}`;
const header = "---\nname: verify\ndescription: |\n  Exercise a checkout in the local demo.\n---\n";
const skill = `${header}Run the demo checkout and confirm the receipt.`;

function evaluate(files: NonNullable<SnapshotOptions["files"]>, options: SnapshotOptions = {}) {
  return runCheck(check, makeSnapshot({ paths: Object.keys(files), files, ...options }), {});
}

describe("project verification skills", () => {
  it("accepts either root or app skills and folded descriptions", () => {
    expect(evaluate({ [path]: skill })).toMatchObject({ state: "pass", path });
    expect(evaluate({ [app]: skill.replaceAll("\n", "\r\n") })).toMatchObject({
      state: "pass",
      path: app,
    });
  });

  it("requires an actual skill at a directory boundary", () => {
    const files = { [`not${path}`]: skill, [`${path}.bak`]: skill, "AGENTS.md": skill };

    expect(evaluate(files)).toMatchObject({ state: "fail", path, pathMissing: true });
  });

  it.each([
    "Run the suite",
    header,
    `${header}# Verify\n<!-- Write the procedure -->`,
    skill.replace("verify", "repair"),
    skill.replace("description: |", "description: []\n#"),
    skill.replace("name: verify", "name: verify\nname: verify"),
    skill.replace("Exercise a checkout in the local demo.", "  "),
  ])("reports an invalid app skill even when the root passes", (bad) => {
    expect(evaluate({ [path]: skill, [app]: bad })).toMatchObject({ state: "fail", path: app });
  });

  it("distinguishes unavailable evidence from absence and keeps contents private", () => {
    expect(evaluate({}, { tree: null }).state).toBe("unknown");
    expect(evaluate({}, { truncated: true }).state).toBe("unknown");
    expect(evaluate({}, { paths: [app] }).state).toBe("unknown");
    expect(evaluate({ [app]: { error: "private source" } }).state).toBe("unknown");
    expect(JSON.stringify(evaluate({ [path]: "---\n[private source\n---\n" }))).not.toContain(
      "private source",
    );
  });
});
