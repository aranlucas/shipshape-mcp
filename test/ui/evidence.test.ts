import { describe, expect, it } from "vitest";
import type { CheckResult } from "@/api/contract";
import { evidenceLink } from "@/ui/evidence";
import { repoSummary } from "@test/helpers/summaries";

const repo = repoSummary("octo/demo", { private: true });

const sha = "a".repeat(40);

const check: CheckResult = {
  type: "file-contains",
  label: "config",
  state: "fail",
  path: "config/a #.json",
  expected: "value",
  actual: "different",
  detail: null,
};

describe("inspection evidence links", () => {
  it.each([
    ["portless-dev", "apps/web/package.json"],
    ["cloudflare-cf-cli", "apps/web/package.json"],
    ["verify-skill", ".agents/skills/verify/SKILL.md"],
    ["infisical-varlock", "apps/web/.env.schema"],
    ["vitest-test-script", "apps/web/package.json"],
    ["required-package-scripts", "packages/core/package.json"],
    ["oxforge-format", "oxfmt.config.ts"],
    ["husky-lint-staged", ".husky/pre-commit"],
  ])("links %s to the inspected file at the evaluated commit", (type, path) => {
    expect(evidenceLink(repo, sha, { ...check, type, path })).toBe(
      `https://github.com/octo/demo/blob/${sha}/${path}`,
    );
  });
  it.each(["ci-required-checks", "pr-workflow-efficiency"])(
    "links %s job definitions at the evaluated commit",
    (type) => {
      expect(
        evidenceLink(repo, sha, {
          ...check,
          type,
          path: ".github/workflows/ci.yml",
        }),
      ).toBe(`https://github.com/octo/demo/blob/${sha}/.github/workflows/ci.yml`);
    },
  );
  it("pins and encodes file evidence at the individual evaluated commit", () => {
    expect(evidenceLink(repo, sha, check)).toBe(
      `https://github.com/octo/demo/blob/${sha}/config/a%20%23.json`,
    );
  });
  it("uses the inspected tree for a missing file", () => {
    expect(evidenceLink(repo, sha, { ...check, type: "file-exists", actual: "false" })).toBe(
      `https://github.com/octo/demo/tree/${sha}`,
    );
  });
  it("uses the inspected tree when any file-backed check reports a missing path", () => {
    expect(
      evidenceLink(repo, sha, { ...check, type: "file-contains", actual: null, pathMissing: true }),
    ).toBe(`https://github.com/octo/demo/tree/${sha}`);
    // A present file whose value is absent keeps the file link.
    expect(evidenceLink(repo, sha, { ...check, type: "yaml-path", actual: null })).toBe(
      `https://github.com/octo/demo/blob/${sha}/config/a%20%23.json`,
    );
  });
  it("does not invent source evidence for settings, missing SHAs or unsafe paths", () => {
    expect(evidenceLink(repo, sha, { ...check, type: "branch-protection" })).toBeNull();
    expect(evidenceLink(repo, null, check)).toBeNull();
    expect(evidenceLink(repo, "main", check)).toBeNull();
    expect(evidenceLink(repo, sha, { ...check, path: "../secret" })).toBeNull();
  });
});
