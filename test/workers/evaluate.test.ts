import { advanceRetryTimers } from "@test/helpers/retry-timers";
import type { JsonValue } from "@test/helpers/json";
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PracticeState } from "@/api/contract";
import type { AppEnv } from "@/env";
import { evaluateRepository } from "@/practices/evaluate";
import { type Catalog, type CatalogPractice, readStoredCatalog } from "@/practices/catalog";
import {
  type EvaluatedCell,
  type StoredRepository,
  type StoredResult,
  deleteResultsNotIn,
  readResults,
  upsertRepositories,
  writeCatalog,
  writeResults,
} from "@/practices/store";
import { parsePractice, type Practice } from "@/practices/schema";

// SAFETY: cloudflare:test supplies the configured Worker bindings used by evaluations.
const appEnv = env as AppEnv;

const repoName = "octo/demo";

const headSha = "b".repeat(40);

const catalogSha = "a".repeat(40);

const nextCatalogSha = "d".repeat(40);

const oldCheckedAt = "2026-10-01T12:00:00.000Z";

const repository: StoredRepository = {
  fullName: repoName,
  owner: "octo",
  name: "demo",
  installationId: 42,
  private: false,
  archived: false,
  fork: false,
  language: "TypeScript",
  defaultBranch: "main",
  pushedAt: "2026-10-01T00:00:00.000Z",
  url: "https://github.com/octo/demo",
};

function validPractice(
  id: string,
  kind: Practice["kind"],
  checks: Practice["checks"],
  appliesTo: Partial<Practice["appliesTo"]> = {},
): CatalogPractice {
  const practice: Practice = {
    version: 1,
    id,
    title: id,
    summary: `Practice ${id}`,
    kind,
    appliesTo: {
      include: ["*"],
      exclude: [],
      archived: false,
      forks: false,
      ...appliesTo,
    },
    checks,
  };

  return {
    id,
    folder: id,
    yaml: JSON.stringify(practice),
    instructions: null,
    files: {},
    parsed: { ok: true, practice },
  };
}

function invalidPractice(id: string): CatalogPractice {
  const yaml = `version: 1\nid: ${id}\ntitle: Broken\nsummary: Broken\nkind: files\nchecks: []\n`;

  return {
    id,
    folder: id,
    yaml,
    instructions: null,
    files: {},
    parsed: parsePractice(yaml, id),
  };
}

function catalog(practices: CatalogPractice[], sha = catalogSha): Catalog {
  return { repo: "aranlucas/practices", sha, practices };
}

function cell(
  state: PracticeState,
  checkedAt: string | null = null,
  failing = 0,
  unknown = 0,
): EvaluatedCell {
  return { state, checkedAt, failing, unknown };
}

function storedRow(
  practiceId: string,
  state: PracticeState = "pass",
  checkedAt: string | null = oldCheckedAt,
): StoredResult {
  return {
    repo: repoName,
    practiceId,
    cell: cell(state, checkedAt),
    checks: [],
    headSha,
    catalogSha,
  };
}

async function seed(catalogValue: Catalog, rows: StoredResult[] = []): Promise<void> {
  await upsertRepositories(appEnv.DB, [repository], new Date().toISOString());
  await writeCatalog(appEnv.DB, catalogValue, new Date().toISOString());

  if (rows.length > 0) {
    await writeResults(appEnv.DB, rows);
  }
}

function jsonResponse(value: JsonValue, status = 200): Response {
  return Response.json(value, { status });
}

interface FetchCall {
  method: string;
  path: string;
}

interface GitHubSettings {
  allow_auto_merge?: boolean;
  allow_squash_merge?: boolean;
}

interface GitHubMockOptions {
  failedRead?: { path: string; status: number };
  tokenStatus?: number;
  headStatus?: number;
  treeStatus?: number;
  treeTruncated?: boolean;
  treePaths?: string[];
  settings?: GitHubSettings;
  head?: string;
  fileContent?: string;
  transientContentFailure?: boolean;
  requiredChecks?: string[];
}

function mockGitHub(options: GitHubMockOptions = {}): FetchCall[] {
  const calls: FetchCall[] = [];
  const currentHead = options.head ?? headSha;

  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      calls.push({ method: request.method, path: url.pathname });

      if (request.method === "GET" && url.pathname === options.failedRead?.path) {
        return Promise.resolve(
          jsonResponse({ message: "read unavailable" }, options.failedRead.status),
        );
      }

      if (request.method === "POST" && url.pathname === "/app/installations/42/access_tokens") {
        if (options.tokenStatus && options.tokenStatus !== 200) {
          return Promise.resolve(
            jsonResponse({ message: "token exchange failed" }, options.tokenStatus),
          );
        }

        return Promise.resolve(
          jsonResponse(
            {
              token: "installation-token",
              expires_at: "2030-01-01T00:00:00Z",
            },
            201,
          ),
        );
      }

      if (url.pathname === `/repos/octo/demo/commits/main`) {
        if (options.headStatus && options.headStatus !== 200) {
          return Promise.resolve(
            jsonResponse({ message: "Git Repository is empty" }, options.headStatus),
          );
        }

        return Promise.resolve(jsonResponse({ sha: currentHead }));
      }

      if (url.pathname === `/repos/octo/demo/git/trees/${currentHead}`) {
        if (options.treeStatus && options.treeStatus !== 200) {
          return Promise.resolve(
            jsonResponse({ message: "Git Repository is empty" }, options.treeStatus),
          );
        }

        return Promise.resolve(
          jsonResponse({
            truncated: options.treeTruncated ?? false,
            tree: (options.treePaths ?? ["README.md"]).map((path) => ({
              path,
              mode: "100644",
              type: "blob",
              sha: "e".repeat(40),
              size: 1,
            })),
          }),
        );
      }

      if (url.pathname === "/repos/octo/demo") {
        return Promise.resolve(jsonResponse({ allow_squash_merge: true, ...options.settings }));
      }

      if (url.pathname === "/repos/octo/demo/branches/main") {
        return Promise.resolve(
          jsonResponse({ name: "main", protected: true, commit: { sha: currentHead } }),
        );
      }

      if (url.pathname === "/repos/octo/demo/branches/main/protection") {
        return Promise.resolve(
          jsonResponse({ required_status_checks: { contexts: options.requiredChecks ?? [] } }),
        );
      }

      if (url.pathname.startsWith("/repos/octo/demo/contents/")) {
        if (
          options.transientContentFailure &&
          calls.filter((call) => call.path === url.pathname).length === 1
        ) {
          return Promise.resolve(jsonResponse({ message: "temporary failure" }, 500));
        }

        const content = options.fileContent ?? "content";

        return Promise.resolve(
          jsonResponse({
            type: "file",
            encoding: "base64",
            content: btoa(content),
            size: content.length,
          }),
        );
      }

      return Promise.resolve(jsonResponse({ message: `Unhandled ${url.pathname}` }, 404));
    }),
  );

  return calls;
}

beforeEach(async () => {
  await env.OAUTH_KV.delete("app:installation-token:42:read");
  await appEnv.DB.batch([
    appEnv.DB.prepare("DELETE FROM github_snapshot_cache"),
    appEnv.DB.prepare("DELETE FROM results"),
    appEnv.DB.prepare("DELETE FROM catalog"),
    appEnv.DB.prepare("DELETE FROM repositories"),
  ]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("evaluateRepository", () => {
  it("evaluates a standalone Infisical schema without persisting its source", async () => {
    const practice = validPractice("infisical-varlock", "files", [{ type: "infisical-varlock" }], {
      usesInfisical: true,
    });

    await seed(catalog([practice]));

    const fileContent = [
      "# @plugin(@varlock/infisical-plugin@2.1.3)",
      "# @initInfisical(projectId=demo, environment=dev, identityId=$LOGIN)",
      "# ---",
      "KEY=infisical()",
      "DEFAULT=must-stay-local",
    ].join("\n");

    mockGitHub({ treePaths: ["app/.env.schema"], fileContent });
    await evaluateRepository(appEnv, repoName);

    const results = await readResults(appEnv.DB, repoName);
    expect(results[0]?.cell.state).toBe("pass");
    expect(JSON.stringify(results)).not.toContain("must-stay-local");

    const cached = await appEnv.DB.prepare("SELECT resource FROM github_snapshot_cache").all();
    expect(cached.results).toHaveLength(1);
    expect(cached.results[0]?.resource).toMatch(/:tree$/u);
  });

  it("shares immutable GitHub inputs between separate practice evaluations", async () => {
    await seed(
      catalog([
        validPractice("first", "files", [
          { type: "file-contains", path: "README.md", text: "content" },
        ]),
        validPractice("second", "files", [
          { type: "file-contains", path: "README.md", text: "content" },
          { type: "file-contains", path: "config.txt", text: "content" },
        ]),
      ]),
    );
    const calls = mockGitHub({ treePaths: ["README.md", "config.txt"] });
    await evaluateRepository(appEnv, repoName, { practiceId: "first" });
    calls.length = 0;

    await evaluateRepository(appEnv, repoName, { practiceId: "second" });

    expect(calls.map((call) => call.path)).toEqual([
      "/repos/octo/demo/commits/main",
      "/repos/octo/demo/contents/config.txt",
    ]);
    expect((await readResults(appEnv.DB, repoName)).every((row) => row.cell.state === "pass")).toBe(
      true,
    );
  });

  it("does not reuse a truncated tree when another practice needs a complete inventory", async () => {
    await seed(
      catalog([
        validPractice("first", "files", [
          { type: "file-exists", path: "README.md", absent: false },
        ]),
        validPractice("second", "files", [
          { type: "file-exists", path: "other.txt", absent: false },
        ]),
      ]),
    );
    mockGitHub({ treePaths: ["README.md"], treeTruncated: true });
    await evaluateRepository(appEnv, repoName, { practiceId: "first" });
    const calls = mockGitHub({ treePaths: ["README.md", "other.txt"] });

    await evaluateRepository(appEnv, repoName, { practiceId: "second" });

    expect(calls.some((call) => call.path.includes("/git/trees/"))).toBe(true);
    expect(
      (await readResults(appEnv.DB, repoName)).find((row) => row.practiceId === "second")?.cell
        .state,
    ).toBe("pass");
  });

  it("fetches new file content after the repository head changes", async () => {
    await seed(
      catalog([
        validPractice("readme", "files", [
          { type: "file-contains", path: "README.md", text: "original" },
        ]),
      ]),
    );
    mockGitHub({ fileContent: "original" });
    await evaluateRepository(appEnv, repoName);
    const calls = mockGitHub({ head: "c".repeat(40), fileContent: "changed" });

    await evaluateRepository(appEnv, repoName);

    expect(calls.some((call) => call.path === "/repos/octo/demo/contents/README.md")).toBe(true);
    expect((await readResults(appEnv.DB, repoName))[0]?.cell.state).toBe("fail");
  });

  it("revalidates a cached dependency definition and replaces its old invalid result", async () => {
    const practice = validPractice("dependency-presence", "files", [
      { type: "dependency", file: "package.json", name: "example-package" },
    ]);

    practice.parsed = {
      ok: false,
      id: practice.id,
      issues: [
        { path: "checks.0.version", message: "Invalid input: expected string, received undefined" },
      ],
    };
    const previous = storedRow(practice.id, "unknown");
    previous.cell.unknown = 1;
    await seed(catalog([practice]), [previous]);
    mockGitHub({
      treePaths: ["package.json"],
      fileContent: JSON.stringify({ devDependencies: { "example-package": "^1.2.3" } }),
    });

    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");

    const [stored] = await readResults(appEnv.DB, repoName);
    expect(stored).toMatchObject({
      headSha,
      catalogSha,
      cell: { state: "pass", unknown: 0 },
      checks: [{ label: "example-package declared", actual: "^1.2.3" }],
    });
    expect(stored?.cell.checkedAt).not.toBe(oldCheckedAt);
  });

  it("retries a transient content read and persists a passing presence-only dependency result", async () => {
    advanceRetryTimers();

    const practice = validPractice("oxforge", "files", [
      { type: "dependency", file: "package.json", name: "@aranlucas/oxforge" },
    ]);

    await seed(catalog([practice]));

    const calls = mockGitHub({
      treePaths: ["package.json"],
      fileContent: JSON.stringify({ devDependencies: { "@aranlucas/oxforge": "^0.2.2" } }),
      transientContentFailure: true,
    });

    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");

    const [stored] = await readResults(appEnv.DB, repoName);
    expect(stored?.cell).toMatchObject({ state: "pass", unknown: 0 });
    expect(stored?.checks[0]).toMatchObject({
      label: "@aranlucas/oxforge declared",
      actual: "^0.2.2",
      detail: null,
    });
    expect(
      calls.filter((call) => call.path === "/repos/octo/demo/contents/package.json"),
    ).toHaveLength(2);
  });

  it("persists pass and fail results for a 512 KiB file when the match is at the end", async () => {
    const needle = "needle-at-end";
    const fileContent = `${"x".repeat(512 * 1024 - needle.length)}${needle}`;

    const practices = [
      validPractice("present", "files", [
        { type: "file-contains", path: "README.md", text: needle },
      ]),
      validPractice("absent", "files", [
        { type: "file-contains", path: "README.md", text: "different-needle" },
      ]),
    ];

    await seed(catalog(practices));
    mockGitHub({ fileContent });

    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");

    const rows = await readResults(appEnv.DB, repoName);
    expect(new Map(rows.map((row) => [row.practiceId, row])).get("present")?.cell.state).toBe(
      "pass",
    );
    expect(new Map(rows.map((row) => [row.practiceId, row])).get("absent")?.cell.state).toBe(
      "fail",
    );
  });

  it("persists 40 control-heavy diagnostics within the serialized D1 item bound", async () => {
    const fileContent = `${"\u0001".repeat(512 * 1024 - 4)}END!`;

    const checks: Practice["checks"] = [
      ...Array.from({ length: 39 }, () => ({
        type: "file-matches" as const,
        path: "README.md",
        source: "files/check.txt",
      })),
      { type: "file-contains", path: "README.md", text: "missing" },
    ];

    const practice = validPractice("control-heavy", "files", checks);

    practice.files = { "files/check.txt": fileContent };
    await seed(catalog([practice]));
    mockGitHub({ fileContent });

    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");

    const [stored] = await readResults(appEnv.DB, repoName);
    expect(stored?.cell.state).toBe("fail");
    expect(stored?.checks).toHaveLength(40);
    expect(stored?.checks.at(-1)?.state).toBe("fail");
  }, 30_000);

  it.each([true, false, undefined])(
    "does not penalize private repositories for auto-merge setting %s",
    async (allowAutoMerge) => {
      await seed(
        catalog([
          validPractice(
            "allow-auto-merge",
            "settings",
            [{ type: "setting", key: "allow_auto_merge", equals: true }],
            { visibility: "public" },
          ),
        ]),
      );
      await upsertRepositories(
        appEnv.DB,
        [{ ...repository, private: true }],
        new Date().toISOString(),
      );
      mockGitHub({
        settings: allowAutoMerge === undefined ? {} : { allow_auto_merge: allowAutoMerge },
      });

      await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");

      const [stored] = await readResults(appEnv.DB, repoName);
      expect(stored?.cell).toMatchObject({ state: "not_applicable", failing: 0, unknown: 0 });
      expect(stored?.checks).toEqual([]);
    },
  );

  it("evaluates passing, failing, and language-inapplicable practices into D1", async () => {
    const practices = [
      validPractice("readme", "files", [{ type: "file-exists", path: "README.md", absent: false }]),
      validPractice("missing", "files", [
        { type: "file-exists", path: "missing.md", absent: false },
      ]),
      validPractice(
        "python-only",
        "files",
        [{ type: "file-exists", path: "README.md", absent: false }],
        { languages: ["Python"] },
      ),
    ];

    await seed(catalog(practices));
    mockGitHub({ treePaths: ["README.md"] });

    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");

    const rows = await readResults(appEnv.DB, repoName);
    expect(rows).toHaveLength(3);
    const byId = new Map(rows.map((row) => [row.practiceId, row]));

    expect(byId.get("readme")?.cell).toMatchObject({
      state: "pass",
      failing: 0,
      unknown: 0,
    });
    expect(byId.get("missing")?.cell).toMatchObject({
      state: "fail",
      failing: 1,
      unknown: 0,
    });
    expect(byId.get("python-only")?.cell).toMatchObject({
      state: "not_applicable",
      failing: 0,
      unknown: 0,
    });
    expect(rows.every((row) => row.cell.checkedAt !== null)).toBe(true);
    expect(byId.get("missing")?.checks[0]?.state).toBe("fail");
  });

  it("skips unchanged evaluations after reading only the current head SHA", async () => {
    const practices = [
      validPractice("readme", "files", [{ type: "file-exists", path: "README.md", absent: false }]),
    ];

    await seed(catalog(practices));
    const calls = mockGitHub({ treePaths: ["README.md"] });
    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");

    calls.length = 0;
    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("skipped");
    expect(calls).toEqual([{ method: "GET", path: "/repos/octo/demo/commits/main" }]);
  });

  it("rechecks mutable settings after they change without a new commit", async () => {
    const practices = [
      validPractice("squash", "settings", [
        { type: "setting", key: "allow_squash_merge", equals: true },
      ]),
    ];

    await seed(catalog(practices));
    mockGitHub({ settings: { allow_squash_merge: true } });
    await evaluateRepository(appEnv, repoName);
    expect((await readResults(appEnv.DB, repoName))[0]?.cell.state).toBe("pass");

    const calls = mockGitHub({ settings: { allow_squash_merge: false } });
    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");
    expect(calls.some((call) => call.path === "/repos/octo/demo")).toBe(true);
    expect((await readResults(appEnv.DB, repoName))[0]?.cell.state).toBe("fail");
  });

  it("preserves cached file results while rechecking mutable settings", async () => {
    await seed(
      catalog([
        validPractice("readme", "files", [
          { type: "file-contains", path: "README.md", text: "content" },
        ]),
        validPractice("squash", "settings", [
          { type: "setting", key: "allow_squash_merge", equals: true },
        ]),
      ]),
    );
    const calls = mockGitHub();
    await evaluateRepository(appEnv, repoName);

    const previous = (await readResults(appEnv.DB, repoName)).find(
      (row) => row.practiceId === "readme",
    );

    calls.length = 0;

    await evaluateRepository(appEnv, repoName);

    expect(calls.map((call) => call.path)).toEqual([
      "/repos/octo/demo/commits/main",
      "/repos/octo/demo",
    ]);
    expect(
      (await readResults(appEnv.DB, repoName)).find((row) => row.practiceId === "readme"),
    ).toEqual(previous);
  });

  it("rechecks a missing practice even when another result matches the current head and catalog", async () => {
    await seed(
      catalog([
        validPractice("readme", "files", [
          { type: "file-exists", path: "README.md", absent: false },
        ]),
        validPractice("missing", "files", [
          { type: "file-exists", path: "missing.txt", absent: false },
        ]),
      ]),
    );
    mockGitHub();
    await evaluateRepository(appEnv, repoName);
    await deleteResultsNotIn(appEnv.DB, repoName, ["readme"]);

    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");

    expect(
      (await readResults(appEnv.DB, repoName)).find((row) => row.practiceId === "missing")?.cell
        .state,
    ).toBe("fail");
  });

  it("replaces the previous evaluator's cleanup failure once even at the same commit", async () => {
    const id = "pr-workflow-efficiency";
    const practice = validPractice(id, "files", [{ type: "pr-workflow-efficiency" }]);

    await seed(catalog([practice]), [
      {
        ...storedRow(id),
        cell: cell("fail", oldCheckedAt, 1),
        // Persisted by evaluator v1 for the octo/demo fixture.
        evaluationKey: '[1,42,"main",false,false,false,"TypeScript"]',
      },
    ]);
    mockGitHub({
      treePaths: [".github/workflows/cleanup.yml"],
      fileContent:
        "on: {pull_request: {types: [closed]}}\njobs: {cleanup: {runs-on: ubuntu-latest}}",
    });

    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");
    expect((await readResults(appEnv.DB, repoName))[0]?.cell.state).toBe("pass");
    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("skipped");
  });

  it.each([null, "older-evaluator"])(
    "recomputes results with an obsolete evaluation key (%s)",
    async (key) => {
      await seed(
        catalog([
          validPractice("readme", "files", [
            { type: "file-exists", path: "README.md", absent: false },
          ]),
        ]),
      );
      const calls = mockGitHub();
      await evaluateRepository(appEnv, repoName);
      await appEnv.DB.prepare("UPDATE results SET evaluation_key = ? WHERE repo_full_name = ?")
        .bind(key, repoName)
        .run();
      calls.length = 0;

      await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");

      expect(calls.map((call) => call.path)).toEqual(["/repos/octo/demo/commits/main"]);
      expect((await readResults(appEnv.DB, repoName))[0]?.evaluationKey).toEqual(
        expect.any(String),
      );
    },
  );

  it.each([{ archived: true }, { fork: true }, { private: true }, { language: "Rust" }])(
    "invalidates file results when repository applicability changes (%j)",
    async (change) => {
      const practice = validPractice(
        "readme",
        "files",
        [{ type: "file-exists", path: "README.md", absent: false }],
        { visibility: "public", languages: ["TypeScript"] },
      );

      await seed(catalog([practice]));
      mockGitHub();
      await evaluateRepository(appEnv, repoName);
      await upsertRepositories(appEnv.DB, [{ ...repository, ...change }], new Date().toISOString());

      await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");

      expect((await readResults(appEnv.DB, repoName))[0]?.cell.state).toBe("not_applicable");
    },
  );

  it("rechecks only unknown file practices while preserving healthy cached evidence", async () => {
    await seed(
      catalog([
        validPractice("readme", "files", [
          { type: "file-contains", path: "README.md", text: "content" },
        ]),
        validPractice("other", "files", [
          { type: "file-contains", path: "other.txt", text: "content" },
        ]),
      ]),
    );
    mockGitHub({
      treePaths: ["README.md", "other.txt"],
      failedRead: { path: "/repos/octo/demo/contents/other.txt", status: 403 },
    });
    await evaluateRepository(appEnv, repoName);

    const healthy = (await readResults(appEnv.DB, repoName)).find(
      (row) => row.practiceId === "readme",
    );

    const calls = mockGitHub({ treePaths: ["README.md", "other.txt"] });

    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");

    expect(
      calls.filter((call) => call.path.includes("/contents/")).map((call) => call.path),
    ).toEqual(["/repos/octo/demo/contents/other.txt"]);
    const rows = await readResults(appEnv.DB, repoName);
    expect(rows.find((row) => row.practiceId === "readme")).toEqual(healthy);
    expect(rows.find((row) => row.practiceId === "other")?.cell.state).toBe("pass");
  });

  it("rechecks an older practice result even when a newer practice matches the head", async () => {
    await seed(
      catalog([
        validPractice("readme", "files", [
          { type: "file-contains", path: "README.md", text: "content" },
        ]),
        validPractice("other", "files", [
          { type: "file-contains", path: "other.txt", text: "content" },
        ]),
      ]),
    );
    mockGitHub({ treePaths: ["README.md", "other.txt"] });
    await evaluateRepository(appEnv, repoName);
    await appEnv.DB.prepare(
      "UPDATE results SET head_sha = ?, checked_at = ? WHERE practice_id = 'other'",
    )
      .bind("c".repeat(40), oldCheckedAt)
      .run();
    const calls = mockGitHub({ treePaths: ["README.md", "other.txt"] });

    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");

    expect(calls.map((call) => call.path)).toEqual(["/repos/octo/demo/commits/main"]);
    expect((await readResults(appEnv.DB, repoName)).every((row) => row.headSha === headSha)).toBe(
      true,
    );
  });

  it.each(["catalog", "branch"] as const)(
    "invalidates cached files when the %s changes",
    async (change) => {
      const value = catalog([
        validPractice("readme", "files", [
          { type: "file-contains", path: "README.md", text: "content" },
        ]),
      ]);

      await seed(value);
      mockGitHub();
      await evaluateRepository(appEnv, repoName);

      if (change === "catalog") {
        await writeCatalog(appEnv.DB, { ...value, sha: nextCatalogSha }, new Date().toISOString());
      }

      if (change === "branch") {
        await upsertRepositories(
          appEnv.DB,
          [{ ...repository, defaultBranch: "develop" }],
          new Date().toISOString(),
        );
      }

      const calls = mockGitHub();

      await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");

      expect(calls[0]?.path).toBe(
        `/repos/octo/demo/commits/${change === "branch" ? "develop" : "main"}`,
      );
      const row = (await readResults(appEnv.DB, repoName))[0];
      expect(row?.cell.state).toBe(change === "branch" ? "unknown" : "pass");
      expect(row?.catalogSha).toBe(change === "catalog" ? nextCatalogSha : catalogSha);
    },
  );

  it("rechecks CI protection changes without a new commit or catalog revision", async () => {
    await seed(catalog([validPractice("ci", "files", [{ type: "ci-required-checks" }])]));

    const options = {
      treePaths: [".github/workflows/ci.yml"],
      fileContent: "jobs:\n  ci:\n    runs-on: ubuntu-latest\n",
    };

    mockGitHub({ ...options, requiredChecks: ["ci"] });
    await evaluateRepository(appEnv, repoName);
    expect((await readResults(appEnv.DB, repoName))[0]?.cell.state).toBe("pass");

    const calls = mockGitHub({ ...options, requiredChecks: [] });
    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");
    expect(calls.some((call) => call.path === "/repos/octo/demo/branches/main/protection")).toBe(
      true,
    );
    const row = (await readResults(appEnv.DB, repoName))[0];
    expect(row?.cell.state).toBe("fail");
    expect(row?.checks[0]).toMatchObject({ expected: '["ci"]', actual: "[]" });
  });

  it("re-evaluates when force is true even when head and catalog are unchanged", async () => {
    const practices = [
      validPractice("readme", "files", [{ type: "file-exists", path: "README.md", absent: false }]),
    ];

    await seed(catalog(practices));
    const calls = mockGitHub({ treePaths: ["README.md"] });
    await evaluateRepository(appEnv, repoName);

    calls.length = 0;
    await expect(evaluateRepository(appEnv, repoName, { force: true })).resolves.toBe("evaluated");
    expect(calls.some((call) => call.path === `/repos/octo/demo/git/trees/${headSha}`)).toBe(true);
  });

  it.each([404, 401, 500, 502, 503, 504])(
    "marks existing results unknown and preserves checked_at for installation token HTTP %s",
    async (status) => {
      const practices = [
        validPractice("readme", "files", [
          { type: "file-exists", path: "README.md", absent: false },
        ]),
      ];

      await seed(catalog(practices), [storedRow("readme")]);
      mockGitHub({ tokenStatus: status });

      await expect(evaluateRepository(appEnv, repoName)).resolves.toBe(
        status >= 500 ? "retry" : "unavailable",
      );

      const rows = await readResults(appEnv.DB, repoName);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.cell).toMatchObject({ state: "unknown", checkedAt: oldCheckedAt });
      expect(JSON.stringify(rows)).toContain("GitHub App installation unavailable");
    },
  );

  it.each([
    "/repos/octo/demo/commits/main",
    `/repos/octo/demo/git/trees/${headSha}`,
    "/repos/octo/demo/contents/README.md",
    "/repos/octo/demo",
    "/repos/octo/demo/branches/main",
    "/repos/octo/demo/branches/main/protection",
  ])("requests a queue retry after exhausting HTTP 500 reads at %s", async (path) => {
    advanceRetryTimers();
    await seed(
      catalog([
        validPractice("readme", "files", [
          { type: "file-contains", path: "README.md", text: "content" },
        ]),
        validPractice("squash", "settings", [
          { type: "setting", key: "allow_squash_merge", equals: true },
        ]),
        validPractice("protection", "settings", [
          { type: "branch-protection", key: "enforceAdmins", equals: false },
        ]),
      ]),
    );
    const calls = mockGitHub({ failedRead: { path, status: 500 } });

    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("retry");

    expect(calls.filter((call) => call.path === path)).toHaveLength(3);
    const rows = await readResults(appEnv.DB, repoName);
    expect(rows).toHaveLength(3);
    expect(rows.some((row) => row.cell.state === "unknown")).toBe(true);
    expect(rows.some((row) => row.cell.state === "pass")).toBe(true);
    expect(rows.some((row) => row.cell.state === "fail")).toBe(false);
  });

  it("retries one practice without reading or rewriting completed practices", async () => {
    advanceRetryTimers();
    await seed(
      catalog([
        validPractice("readme", "files", [
          { type: "file-contains", path: "README.md", text: "content" },
        ]),
        validPractice("squash", "settings", [
          { type: "setting", key: "allow_squash_merge", equals: true },
        ]),
      ]),
    );
    mockGitHub({ failedRead: { path: "/repos/octo/demo/contents/README.md", status: 500 } });
    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("retry");

    const completed = (await readResults(appEnv.DB, repoName)).find(
      (row) => row.practiceId === "squash",
    );

    expect(completed?.cell.state).toBe("pass");

    const calls = mockGitHub();
    await expect(evaluateRepository(appEnv, repoName, { practiceId: "readme" })).resolves.toBe(
      "evaluated",
    );
    const rows = await readResults(appEnv.DB, repoName);
    expect(rows.find((row) => row.practiceId === "readme")?.cell.state).toBe("pass");
    expect(rows.find((row) => row.practiceId === "squash")).toEqual(completed);
    expect(calls.some((call) => call.path === "/repos/octo/demo")).toBe(false);
  });

  it.each([403, 404])("does not request a queue retry for HTTP %s reads", async (status) => {
    await seed(
      catalog([
        validPractice("readme", "files", [
          { type: "file-contains", path: "README.md", text: "content" },
        ]),
      ]),
    );
    const path = "/repos/octo/demo/contents/README.md";
    const calls = mockGitHub({ failedRead: { path, status } });

    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");

    expect(calls.filter((call) => call.path === path)).toHaveLength(1);
    expect((await readResults(appEnv.DB, repoName))[0]?.cell.state).toBe("unknown");
  });

  it("requests delayed retry after a GitHub rate limit response", async () => {
    await seed(
      catalog([
        validPractice("readme", "files", [
          { type: "file-contains", path: "README.md", text: "content" },
        ]),
      ]),
    );
    const path = "/repos/octo/demo/contents/README.md";
    const calls = mockGitHub({ failedRead: { path, status: 429 } });
    await expect(evaluateRepository(appEnv, repoName)).resolves.toEqual({ retryAfterSeconds: 60 });
    expect(calls.filter((call) => call.path === path)).toHaveLength(1);
    expect((await readResults(appEnv.DB, repoName))[0]?.cell.state).toBe("unknown");
  });

  it("recovers after an unavailable installation even when head and catalog are unchanged", async () => {
    const practices = [
      validPractice("readme", "files", [{ type: "file-exists", path: "README.md", absent: false }]),
    ];

    await seed(catalog(practices), [storedRow("readme")]);
    mockGitHub({ tokenStatus: 404 });

    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("unavailable");
    expect((await readResults(appEnv.DB, repoName))[0]?.cell.checkedAt).toBe(oldCheckedAt);

    const calls = mockGitHub({ treePaths: ["README.md"] });
    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");
    expect(calls.some((call) => call.path === `/repos/octo/demo/git/trees/${headSha}`)).toBe(true);
  });

  it("keeps settings checks evaluable when an empty repository tree returns 409", async () => {
    const practices = [
      validPractice("file-practice", "files", [
        { type: "file-exists", path: "README.md", absent: false },
      ]),
      validPractice("settings-practice", "settings", [
        { type: "setting", key: "allow_squash_merge", equals: true },
      ]),
    ];

    await seed(catalog(practices));
    const calls = mockGitHub({ treeStatus: 409 });

    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");
    const firstRows = await readResults(appEnv.DB, repoName);
    const firstById = new Map(firstRows.map((row) => [row.practiceId, row]));
    expect(firstById.get("file-practice")?.cell.state).toBe("unknown");
    expect(JSON.stringify(firstById.get("file-practice"))).toContain("Repository has no commits");
    expect(firstById.get("settings-practice")?.cell.state).toBe("pass");
    expect(calls.some((call) => call.path === "/repos/octo/demo")).toBe(true);
  });

  it("retries a tree failure even when the head and catalog remain unchanged", async () => {
    const practices = [
      validPractice("file-practice", "files", [
        { type: "file-exists", path: "README.md", absent: false },
      ]),
    ];

    await seed(catalog(practices));
    mockGitHub({ treeStatus: 409 });

    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");

    const calls = mockGitHub({ treePaths: ["README.md"] });
    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");
    expect(calls.some((call) => call.path === `/repos/octo/demo/git/trees/${headSha}`)).toBe(true);
    expect((await readResults(appEnv.DB, repoName))[0]?.cell.state).toBe("pass");
  });

  it("does not skip a repeated evaluation when the repository head is unavailable", async () => {
    const practices = [
      validPractice("file-practice", "files", [
        { type: "file-exists", path: "README.md", absent: false },
      ]),
    ];

    await seed(catalog(practices));
    const calls = mockGitHub({ headStatus: 409 });

    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");
    calls.length = 0;
    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");
    expect(calls.filter((call) => call.path === "/repos/octo/demo/commits/main")).toHaveLength(1);
  });

  it("stores invalid practices as unknown while evaluating valid practices", async () => {
    const practices = [
      validPractice("readme", "files", [{ type: "file-exists", path: "README.md", absent: false }]),
      invalidPractice("broken"),
    ];

    await seed(catalog(practices));
    mockGitHub({ treePaths: ["README.md"] });

    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");

    const rows = await readResults(appEnv.DB, repoName);
    const byId = new Map(rows.map((row) => [row.practiceId, row]));
    expect(byId.get("broken")?.cell.state).toBe("unknown");
    expect(byId.get("broken")?.checks).toEqual([]);
    expect(byId.get("readme")?.cell.state).toBe("pass");
    const stored = await readStoredCatalog(appEnv.DB);
    const parsed = stored?.practices.find((practice) => practice.id === "broken")?.parsed;
    expect(parsed?.ok).toBe(false);
  });

  it("keeps a multi-chunk result write atomic when a later chunk fails", async () => {
    await seed(catalog([]), [storedRow("practice-0")]);
    await appEnv.DB.prepare(
      `CREATE TRIGGER reject_result_chunk
       BEFORE INSERT ON results
       WHEN NEW.practice_id = 'practice-100'
       BEGIN
         SELECT RAISE(ABORT, 'synthetic chunk failure');
       END`,
    ).run();

    const rows = Array.from({ length: 101 }, (_, index) => storedRow(`practice-${index}`, "fail"));

    try {
      await expect(writeResults(appEnv.DB, rows)).rejects.toThrow("synthetic chunk failure");
    } finally {
      await appEnv.DB.prepare("DROP TRIGGER reject_result_chunk").run();
    }

    const persisted = await readResults(appEnv.DB, repoName);
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({ practiceId: "practice-0", headSha });
    expect(persisted[0]?.cell.checkedAt).toBe(oldCheckedAt);
  });

  it("deletes stored result rows for practices removed from the catalog", async () => {
    const keep = validPractice("keep", "files", [
      { type: "file-exists", path: "README.md", absent: false },
    ]);

    const removed = validPractice("removed", "files", [
      { type: "file-exists", path: "README.md", absent: false },
    ]);

    await seed(catalog([keep, removed]), [storedRow("keep"), storedRow("removed")]);
    await writeCatalog(appEnv.DB, catalog([keep], nextCatalogSha), new Date().toISOString());
    mockGitHub({ treePaths: ["README.md"] });

    await expect(evaluateRepository(appEnv, repoName)).resolves.toBe("evaluated");

    expect((await readResults(appEnv.DB, repoName)).map((row) => row.practiceId)).toEqual(["keep"]);
  });

  it("deletes obsolete results when a catalog has more than 100 practices", async () => {
    const rows = Array.from({ length: 101 }, (_, index) => storedRow(`practice-${index}`));
    await seed(catalog([]), rows);

    await deleteResultsNotIn(
      appEnv.DB,
      repoName,
      rows.slice(0, -1).map((row) => row.practiceId),
    );

    expect(await readResults(appEnv.DB, repoName)).toHaveLength(100);
    expect(
      (await readResults(appEnv.DB, repoName)).some((row) => row.practiceId === "practice-100"),
    ).toBe(false);
  });
});
