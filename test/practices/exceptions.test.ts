import { describe, expect, it } from "vitest";

import type { PracticeState } from "@/api/contract";
import type { CatalogPractice } from "@/practices/catalog-definition";
import { applyException, practiceVersion, type StoredException } from "@/practices/exceptions";
import { parsePractice } from "@/practices/schema";

const stored: StoredException = {
  reason: "Go service, no JavaScript tooling",
  until: "2027-01-31",
  practiceVersion: "v1",
  acceptedChecks: [0],
  acceptedAt: "2026-12-01T00:00:00.000Z",
};

const hook = { position: 0, label: "Hook exists" };

const script = { position: 1, label: "Script exists" };

function shown(
  state: PracticeState,
  overrides: Partial<Parameters<typeof applyException>[1]> = {},
) {
  return applyException(stored, {
    cell: { state, checkedAt: "2026-12-20T00:00:00.000Z", failing: 1, unknown: 0 },
    failing: [hook],
    practiceVersion: "v1",
    today: "2027-01-31",
    ...overrides,
  });
}

describe("accepted exceptions", () => {
  it("shows a covered failure as accepted through its last day, then as failing", () => {
    expect(shown("fail")).toMatchObject({ state: "accepted", exception: { status: "active" } });
    expect(shown("fail", { today: "2027-02-01" })).toMatchObject({
      state: "fail",
      exception: { status: "expired", reason: stored.reason },
    });
  });

  it("never turns unknown evidence into accepted", () => {
    expect(shown("unknown")).toMatchObject({
      state: "unknown",
      exception: { status: "unverified" },
    });
  });

  it.each(["pass", "not_applicable"] as const)(
    "is no longer needed once the result is %s",
    (state) => {
      expect(shown(state, { failing: [], today: "2027-06-01" })).toMatchObject({
        state,
        exception: { status: "not_needed" },
      });
    },
  );

  it("reopens when the practice's checks changed or another check starts failing", () => {
    expect(shown("fail", { practiceVersion: "v2" })).toMatchObject({
      state: "fail",
      exception: { status: "practice_changed" },
    });
    expect(shown("fail", { failing: [hook, script] })).toMatchObject({
      state: "fail",
      exception: { status: "new_failures", newFailures: ["Script exists"] },
    });
  });
});

const yaml = `version: 1
id: hooks
title: Hooks
summary: Keep hooks configured
kind: files
checks:
  - type: file-matches
    path: .husky/pre-commit
    source: files/pre-commit
`;

function definition(overrides: Partial<CatalogPractice> = {}): CatalogPractice {
  const source = overrides.yaml ?? yaml;

  return {
    id: "hooks",
    folder: "hooks",
    yaml: source,
    instructions: null,
    files: { "files/pre-commit": "lint", "files/example.md": "example" },
    parsed: parsePractice(source, "hooks"),
    ...overrides,
  };
}

describe("practice versions", () => {
  it("ignores wording, applicability and files no check compares against", () => {
    const reworded = definition({
      yaml: yaml.replace("title: Hooks", "title: Git hooks\nappliesTo:\n  languages: [Go]"),
      instructions: "New instructions",
      files: { "files/pre-commit": "lint", "files/example.md": "changed" },
    });

    expect(practiceVersion(reworded)).toBe(practiceVersion(definition()));
  });

  it("changes with the checks or a template they compare against", () => {
    const versions = [
      definition(),
      definition({ yaml: yaml.replace(".husky/pre-commit", ".husky/pre-push") }),
      definition({ files: { "files/pre-commit": "lint and test" } }),
    ].map(practiceVersion);

    expect(new Set(versions).size).toBe(3);
  });
});
