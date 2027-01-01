/* oxlint-disable anti-slop/no-unknown-parameters */

import { describe, expect, it, vi } from "vitest";
import { createGitHubOctokit } from "@/github/client";
import { CheckSchema, type Check, type Practice } from "@/practices/schema";
import { runCheck } from "@/practices/checks";
import { filesNeeded } from "@/practices/check-inputs";
import { takeSnapshot } from "@/practices/snapshot";
import { snapshotRepository } from "@test/helpers/snapshot";
import { repository } from "@test/helpers/github-fixtures";

const headSha = "b".repeat(40);

type CheckInput = Record<string, string | boolean | undefined>;

function check(value: CheckInput): Check {
  return CheckSchema.parse(value);
}

function response(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function practice(checks: Check[], id = "practice"): Practice {
  return {
    version: 1,
    id,
    title: id,
    summary: "Snapshot fixture",
    kind: checks.some((item) => item.type === "setting" || item.type === "branch-protection")
      ? "settings"
      : "files",
    appliesTo: { include: ["*"], exclude: [], archived: false, forks: false },
    checks,
  };
}

interface RecordedCalls {
  calls: URL[];
}

function expectContentReadsAtHead(fixture: RecordedCalls) {
  expect(
    fixture.calls
      .filter((url) => url.pathname.includes("/contents/"))
      .every((url) => url.searchParams.get("ref") === headSha),
  ).toBe(true);
}

interface SnapshotClientOptions {
  treePaths?: string[];
  treeSizes?: Map<string, number>;
  symlinks?: Set<string>;
  treeStatus?: number;
  treeMessage?: string;
  commitStatus?: number;
  commitMessage?: string;
  contents?: Record<string, { content: string; size?: number } | { error: number }>;
  settings?: Record<string, boolean>;
  settingsStatus?: number;
  fullName?: string;
  alertsStatus?: number;
  protection?: boolean;
  /** GraphQL `repository` fields. */
  graphql?: Record<string, boolean | string>;
  graphqlStatus?: number;
}

function snapshotClient(options: SnapshotClientOptions = {}) {
  const calls: URL[] = [];
  const graphqlBodies: unknown[] = [];

  const client = createGitHubOctokit(
    "synthetic-token",
    (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      calls.push(url);
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");

      // Only the GraphQL settings query may POST; every REST read is a GET.
      expect(method).toBe(url.pathname === "/graphql" ? "POST" : "GET");

      if (url.pathname === "/graphql") {
        return new Request(url, init).json().then((body: unknown) => {
          graphqlBodies.push(body);

          return options.graphqlStatus
            ? response({ message: "unavailable" }, options.graphqlStatus)
            : response({ data: { repository: options.graphql ?? {} } });
        });
      }

      if (url.pathname === "/repos/octo/demo") {
        return Promise.resolve(
          response(
            {
              ...repository,
              full_name: options.fullName ?? repository.full_name,
              ...options.settings,
            },
            options.settingsStatus,
          ),
        );
      }

      if (url.pathname === "/repos/octo/demo/vulnerability-alerts") {
        const status = options.alertsStatus ?? 403;

        return Promise.resolve(
          status === 204 ? new Response(null, { status }) : response({}, status),
        );
      }

      if (url.pathname === "/repos/octo/demo/commits/main") {
        return Promise.resolve(
          response(
            options.commitStatus && options.commitStatus !== 200
              ? { message: options.commitMessage ?? "Git Repository is empty" }
              : { sha: headSha },
            options.commitStatus ?? 200,
          ),
        );
      }

      if (
        url.pathname === "/repos/octo/demo/git/trees/main" ||
        url.pathname === `/repos/octo/demo/git/trees/${headSha}`
      ) {
        return Promise.resolve(
          response(
            options.treeStatus && options.treeStatus !== 200
              ? { message: options.treeMessage ?? "Git Repository is empty" }
              : {
                  truncated: false,
                  tree: (options.treePaths ?? []).map((path: string) => ({
                    path,
                    type: "blob",
                    mode: options.symlinks?.has(path) ? "120000" : "100644",
                    sha: "c".repeat(40),
                    size: options.treeSizes ? options.treeSizes.get(path) : 1,
                  })),
                },
            options.treeStatus ?? 200,
          ),
        );
      }

      if (url.pathname === "/repos/octo/demo/branches/main") {
        return Promise.resolve(
          response({
            name: "main",
            protected: options.protection ?? true,
            commit: { sha: headSha },
          }),
        );
      }

      if (url.pathname === "/repos/octo/demo/branches/main/protection") {
        return Promise.resolve(response({ required_linear_history: true }));
      }

      const contentsPrefix = "/repos/octo/demo/contents/";

      if (url.pathname.startsWith(contentsPrefix)) {
        const path = decodeURIComponent(url.pathname.slice(contentsPrefix.length));
        const item = options.contents?.[path];

        if (item && "error" in item) {
          return Promise.resolve(response({ message: "unreadable" }, item.error));
        }

        const content = item?.content ?? "";

        return Promise.resolve(
          response({
            type: "file",
            encoding: "base64",
            size: item?.size ?? content.length,
            content: btoa(content),
          }),
        );
      }

      return Promise.resolve(response({ message: `Unhandled ${url.pathname}` }, 404));
    },
    { retry: false },
  );

  return { client, calls, graphqlBodies };
}

describe("public workflow evidence", () => {
  it("reads a public pin once without forwarding the installation credential", async () => {
    const pin = "a".repeat(40);
    const use = "octo/template/.github/workflows/build.yml@" + pin;
    const path = ".github/workflows/ci.yml";
    const caller = "on: push\njobs:\n  first:\n    uses: " + use + "\n  second:\n    uses: " + use;

    const { client, calls } = snapshotClient({
      treePaths: [path],
      contents: { [path]: { content: caller } },
    });

    const fetchPublic = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response("on: workflow_call\njobs:\n  run:\n    steps:\n      - run: wrangler deploy"),
      );

    try {
      const rule = check({ type: "cloudflare-cf-cli" });
      const snapshot = await takeSnapshot(client, snapshotRepository, [practice([rule])]);
      expect(fetchPublic).toHaveBeenCalledTimes(1);
      const [url, options] = fetchPublic.mock.calls[0];
      expect(url).toBe(
        "https://raw.githubusercontent.com/octo/template/" + pin + "/.github/workflows/build.yml",
      );
      expect(options?.credentials).toBe("omit");
      expect(options?.redirect).toBe("manual");
      expect(options?.headers).toBeUndefined();
      expect(calls.every((call) => call.pathname.startsWith("/repos/octo/demo/"))).toBe(true);
      expect(runCheck(rule, snapshot, {})).toMatchObject({ state: "fail", path });
    } finally {
      fetchPublic.mockRestore();
    }
  });
});

describe("filesNeeded", () => {
  it("collects content paths and includes the workflow files marker", () => {
    const paths = filesNeeded([
      practice([
        check({ type: "file-exists", path: "README.md", absent: false }),
        check({ type: "file-matches", path: "src/a.ts", source: "files/src/a.ts" }),
        check({ type: "file-contains", path: "README.md", text: "Shipshape" }),
        check({ type: "json-path", file: "package.json", path: "name", exists: true }),
        check({ type: "yaml-path", file: "config.yml", path: "mode", exists: true }),
        check({ type: "dependency", file: "package.json", name: "zod", version: "4.6.7" }),
        check({ type: "workflow", check: "pinned-actions" }),
      ]),
    ]);

    expect(paths).toEqual(
      expect.arrayContaining(["src/a.ts", "README.md", "package.json", "config.yml"]),
    );
    expect(paths.some((path: string) => path.includes(".github/workflows"))).toBe(true);
  });
});

describe("takeSnapshot API reads", () => {
  it("reads verification entry points at the captured head without following instructions or links", async () => {
    const root = ".agents/skills/verify/SKILL.md";
    const app = `apps/web/${root}`;

    const contents = {
      [root]: { content: "[more](private.md)" },
      [app]: { content: "Run the local demo" },
      "private.md": { content: "never read" },
      ".agents/skills/other/SKILL.md": { content: "never read" },
    };

    const fixture = snapshotClient({ treePaths: Object.keys(contents), contents });
    const selected = check({ type: "verify-skill" });
    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [practice([selected])]);

    expect([...snapshot.files.keys()].toSorted()).toEqual([root, app]);
    expectContentReadsAtHead(fixture);
  });

  it("checks Workers sizes in the Git tree without reading assets, links or config", async () => {
    const path = "apps/web/public/model.glb";
    const link = "apps/web/public/link";

    const fixture = snapshotClient({
      treePaths: ["apps/web/cloudflare.config.ts", link, path],
      treeSizes: new Map([
        [link, 40_000_000],
        [path, 26_270_044],
      ]),
      symlinks: new Set([link]),
    });

    const selected = check({ type: "cloudflare-public-assets" });
    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [practice([selected])]);

    expect(runCheck(selected, snapshot, {})).toMatchObject({
      state: "fail",
      path,
      actual: "26270044",
    });
    expect(snapshot.tree?.sizes?.has(link)).toBe(false);
    expect(fixture.calls.some((url) => url.pathname.includes("/contents/"))).toBe(false);
  });

  it("reads only tracked schemas and package manifests for Infisical", async () => {
    const contents = {
      "package.json": { content: "{}" },
      ".env.schema": { content: "PORT=3000" },
      "app/package.json": { content: "{}" },
      "app/.env.schema": { content: "PORT=3000" },
      ".env": { content: "never read" },
      "app/.env.local": { content: "never read" },
      "app/.env.schema.local": { content: "never read" },
      "app/.dev.vars": { content: "never read" },
      "app/varlock.config.ts": { content: "throw new Error('never execute')" },
    };

    const fixture = snapshotClient({ treePaths: Object.keys(contents), contents });
    const selected = check({ type: "infisical-varlock" });
    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [practice([selected])]);

    expect([...snapshot.files.keys()].toSorted()).toEqual([
      ".env.schema",
      "app/.env.schema",
      "app/package.json",
      "package.json",
    ]);
    expectContentReadsAtHead(fixture);
  });

  it("reads every PR workflow at the captured commit for efficiency checks", async () => {
    const contents = {
      ".github/workflows/check.yml": { content: "on: pull_request\njobs: {}" },
      ".github/workflows/other.yaml": { content: "on: push\njobs: {}" },
      ".github/workflows/nested/ignored.yml": { content: "not a workflow" },
      "scripts/check.ts": { content: "throw new Error('never execute')" },
    };

    const fixture = snapshotClient({ treePaths: Object.keys(contents), contents });
    const selected = check({ type: "pr-workflow-efficiency" });
    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [practice([selected])]);

    expect([...snapshot.files.keys()].toSorted()).toEqual([
      ".github/workflows/check.yml",
      ".github/workflows/other.yaml",
    ]);
    expect(runCheck(selected, snapshot, {}).state).toBe("fail");
    expectContentReadsAtHead(fixture);
  });
  it("collects every Wrangler policy input at the captured commit without executing configs", async () => {
    const contents = {
      "packages/worker/package.json": { content: '{"scripts":{"deploy":"wrangler deploy"}}' },
      ".github/workflows/deploy.yaml": {
        content: "jobs:\n  deploy:\n    steps:\n      - run: cf deploy\n",
      },
      "tooling/deploy/action.yaml": {
        content: "runs:\n  using: composite\n  steps:\n    - run: cf deploy\n",
      },
      "cloudflare.config.ts": { content: "throw new Error('never execute')" },
      "pnpm-lock.yaml": { content: "wrangler: transitive" },
      "scripts/deploy.mjs": { content: "throw new Error('never execute')" },
    };

    const fixture = snapshotClient({ treePaths: Object.keys(contents), contents });
    const selected = check({ type: "cloudflare-cf-cli" });
    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [practice([selected])]);

    expect([...snapshot.files.keys()].toSorted()).toEqual([
      ".github/workflows/deploy.yaml",
      "packages/worker/package.json",
      "tooling/deploy/action.yaml",
    ]);
    expect(runCheck(selected, snapshot, {})).toMatchObject({
      state: "fail",
      path: "packages/worker/package.json",
    });
    expectContentReadsAtHead(fixture);
  });
  it("reads only the selected manifest at the captured commit", async () => {
    const contents = {
      "apps/web/package.json": {
        content: JSON.stringify({
          devDependencies: { portless: "0.15.8", cf: "1.0.0" },
          scripts: { dev: "portless run cf dev" },
        }),
      },
      "apps/web/cloudflare.config.ts": { content: "throw new Error('never execute')" },
      "package.json": { content: "{}" },
    };

    const fixture = snapshotClient({ treePaths: Object.keys(contents), contents });
    const selected = check({ type: "portless-dev", directory: "apps/web" });

    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [practice([selected])]);

    expect([...snapshot.files.keys()]).toEqual(["apps/web/package.json"]);
    expect(runCheck(selected, snapshot, {}).state).toBe("pass");
    expectContentReadsAtHead(fixture);
    expect(fixture.calls.some((url) => url.pathname.includes("/branches/"))).toBe(false);
  });

  it("collects the manifest and CI workflow for the test-script rule at the captured commit", async () => {
    const path = ".github/workflows/ci.yml";

    const fixture = snapshotClient({
      treePaths: ["package.json", path],
      contents: {
        "package.json": { content: '{"scripts":{"test":"vitest run"}}' },
        [path]: { content: "jobs:\n  ci:\n    steps:\n      - run: pnpm test\n" },
      },
    });

    const selected = check({ type: "ci-test-script" });

    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [practice([selected])]);

    expect(runCheck(selected, snapshot, {}).state).toBe("pass");
    expect([...snapshot.files.keys()].toSorted()).toEqual([path, "package.json"]);
    expectContentReadsAtHead(fixture);
    expect(fixture.calls.some((url) => url.pathname.includes("/branches/"))).toBe(false);
  });

  it.each(["vitest-test-script", "required-package-scripts"] as const)(
    "reads root and nested manifests at the evaluated commit for %s",
    async (type) => {
      const fixture = snapshotClient({
        treePaths: ["package.json", "apps/web/package.json", "fixtures/package.json", "other.json"],
        contents: {
          "package.json": {
            content:
              '{"scripts":{"test":"vitest run","lint":"oxlint","format":"oxfmt","build":"vite build"}}',
          },
          "apps/web/package.json": {
            content:
              '{"scripts":{"test":"vitest","lint":"oxlint","format":"oxfmt","build":"vite build"}}',
          },
          "fixtures/package.json": { content: "{}" },
        },
      });

      const selected = check({ type });

      const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [
        practice([selected]),
      ]);

      expect([...snapshot.files.keys()].toSorted()).toEqual([
        "apps/web/package.json",
        "fixtures/package.json",
        "package.json",
      ]);
      expect(runCheck(selected, snapshot, {})).toMatchObject({
        state: "fail",
        path: "fixtures/package.json",
      });
      expectContentReadsAtHead(fixture);
    },
  );

  it.each(["vitest-test-script", "required-package-scripts", "cloudflare-cf-cli"] as const)(
    "keeps excess manifests unknown within the shared read budget for %s",
    async (type) => {
      const paths = Array.from({ length: 65 }, (_, index) => `packages/p${index}/package.json`);

      const fixture = snapshotClient({
        treePaths: paths,
        contents: Object.fromEntries(
          paths.map((path) => [
            path,
            {
              content:
                '{"scripts":{"test":"vitest run","lint":"oxlint","format":"oxfmt","build":"vite build"}}',
            },
          ]),
        ),
      });

      const selected = check({ type });

      const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [
        practice([selected]),
      ]);

      expect(fixture.calls.filter((url) => url.pathname.includes("/contents/"))).toHaveLength(64);
      expect(runCheck(selected, snapshot, {})).toMatchObject({
        state: "unknown",
        detail: "Read budget exceeded",
      });
    },
  );

  it("reads commit and tree, but conditionally skips settings and protection endpoints", async () => {
    const fixture = snapshotClient({ treePaths: ["README.md"] });

    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [
      practice([check({ type: "file-exists", path: "README.md", absent: false })]),
    ]);

    expect(snapshot.headSha).toBe(headSha);
    expect(snapshot.tree?.paths).toEqual(new Set(["README.md"]));
    expect(fixture.calls.some((url) => url.pathname === "/repos/octo/demo")).toBe(false);
    expect(fixture.calls.some((url) => url.pathname.includes("/branches/"))).toBe(false);
  });

  it("reads repository settings only when a setting check exists", async () => {
    const fixture = snapshotClient({ settings: { allow_squash_merge: true } });

    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [
      practice([check({ type: "setting", key: "allow_squash_merge", equals: true })]),
    ]);

    expect(snapshot.settings).toEqual(expect.objectContaining({ allow_squash_merge: true }));
    expect(fixture.calls.filter((url) => url.pathname === "/repos/octo/demo")).toHaveLength(1);
    expect(fixture.calls.some((url) => url.pathname.endsWith("/vulnerability-alerts"))).toBe(false);
  });

  it.each([
    [204, "pass"],
    [404, "fail"],
    [403, "unknown"],
    [429, "unknown"],
    [502, "unknown"],
    [200, "unknown"],
  ] as const)(
    "reads the Dependabot setting once and isolates HTTP %i",
    async (alertsStatus, state) => {
      const fixture = snapshotClient({ alertsStatus, graphql: { squashMergeAllowed: true } });
      const alerts = check({ type: "setting", key: "dependabot_alerts_enabled", equals: true });
      const squash = check({ type: "setting", key: "allow_squash_merge", equals: true });

      const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [
        practice([alerts, squash]),
        practice([alerts], "second"),
      ]);

      expect(runCheck(alerts, snapshot, {}).state).toBe(state);
      expect(runCheck(squash, snapshot, {}).state).toBe("pass");
      expect(
        fixture.calls.filter((url) => url.pathname.endsWith("/vulnerability-alerts")),
      ).toHaveLength(1);
      expect(fixture.calls.some((url) => url.pathname.includes("/dependabot/alerts"))).toBe(false);
      expect(snapshot.tree).toBeNull();
    },
  );

  it.each([{ settingsStatus: 404 }, { fullName: "octo/renamed" }])(
    "keeps alerts unknown when the repository cannot be confirmed (%j)",
    async (options) => {
      const fixture = snapshotClient({ ...options, alertsStatus: 404 });
      const alerts = check({ type: "setting", key: "dependabot_alerts_enabled", equals: true });
      const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [practice([alerts])]);

      expect(runCheck(alerts, snapshot, {}).state).toBe("unknown");
      expect(fixture.calls.some((url) => url.pathname.endsWith("/vulnerability-alerts"))).toBe(
        false,
      );
    },
  );

  it("reads merge settings that REST withholds from the read-only token through GraphQL", async () => {
    // The fixture, like REST without contents:write, omits these keys.
    expect(repository).not.toHaveProperty("allow_squash_merge");
    expect(repository).not.toHaveProperty("delete_branch_on_merge");

    const fixture = snapshotClient({
      graphql: { squashMergeAllowed: true, deleteBranchOnMerge: false, autoMergeAllowed: true },
    });

    const squash = check({ type: "setting", key: "allow_squash_merge", equals: true });
    const deleteBranch = check({ type: "setting", key: "delete_branch_on_merge", equals: true });

    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [
      practice([squash, deleteBranch]),
    ]);

    expect(fixture.graphqlBodies).toEqual([
      expect.objectContaining({ variables: { owner: "octo", name: "demo" } }),
    ]);
    expect(snapshot.settings).toEqual(
      expect.objectContaining({ allow_squash_merge: true, delete_branch_on_merge: false }),
    );
    expect(runCheck(squash, snapshot, {}).state).toBe("pass");
    expect(runCheck(deleteBranch, snapshot, {}).state).toBe("fail");
    // Only settings a check reads are added.
    expect(snapshot.settings).not.toHaveProperty("allow_auto_merge");
  });

  it("keeps merge settings that REST discloses without asking GraphQL", async () => {
    const fixture = snapshotClient({
      settings: { allow_squash_merge: false },
      graphql: { squashMergeAllowed: true },
    });

    const squash = check({ type: "setting", key: "allow_squash_merge", equals: true });

    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [practice([squash])]);

    expect(fixture.graphqlBodies).toEqual([]);
    expect(snapshot.settings).toEqual(expect.objectContaining({ allow_squash_merge: false }));
    expect(runCheck(squash, snapshot, {}).state).toBe("fail");
  });

  it("does not ask GraphQL when no merge setting is checked", async () => {
    const fixture = snapshotClient();

    await takeSnapshot(fixture.client, snapshotRepository, [
      practice([
        check({
          type: "setting",
          key: "security_and_analysis.secret_scanning.status",
          equals: "enabled",
        }),
      ]),
    ]);

    expect(fixture.graphqlBodies).toEqual([]);
  });

  it("leaves a withheld merge setting unknown when GraphQL fails", async () => {
    const fixture = snapshotClient({ graphqlStatus: 502 });
    const squash = check({ type: "setting", key: "allow_squash_merge", equals: true });

    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [practice([squash])]);

    expect(runCheck(squash, snapshot, {})).toMatchObject({
      state: "unknown",
      detail: "GitHub did not disclose this setting.",
    });
    // The REST settings still serve other checks.
    expect(snapshot.settings).toEqual(expect.objectContaining({ allow_merge_commit: true }));
  });

  it("reads branch protection when a branch-protection check exists", async () => {
    const fixture = snapshotClient({ treePaths: [], protection: true });

    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [
      practice([check({ type: "branch-protection", key: "requiredLinearHistory", equals: true })]),
    ]);

    expect(snapshot.protection.has("main")).toBe(true);
    expect(fixture.calls.some((url) => url.pathname === "/repos/octo/demo/branches/main")).toBe(
      true,
    );
    expect(
      fixture.calls.some((url) => url.pathname === "/repos/octo/demo/branches/main/protection"),
    ).toBe(true);
  });

  it("collects ci.yml at the captured commit and default-branch protection for CI checks", async () => {
    const path = ".github/workflows/ci.yml";
    const content = "jobs:\n  ci:\n    runs-on: ubuntu-latest\n";

    const fixture = snapshotClient({
      treePaths: [path],
      contents: { [path]: { content } },
    });

    const selected = check({ type: "ci-required-checks" });
    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [practice([selected])]);

    expect(snapshot.files.get(path)).toBe(content);
    expect(snapshot.protection.get("main")?.status).toBe("protected");
    expect(
      fixture.calls
        .find((url) => decodeURIComponent(url.pathname).endsWith(`/contents/${path}`))
        ?.searchParams.get("ref"),
    ).toBe(headSha);
    expect(
      fixture.calls.filter((url) => url.pathname === "/repos/octo/demo/branches/main/protection"),
    ).toHaveLength(1);
    expect(runCheck(selected, snapshot, {}).state).toBe("fail");
  });

  it("turns an empty-repository tree 409 into a null tree with a stable error", async () => {
    const fixture = snapshotClient({ treeStatus: 409 });

    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [
      practice([check({ type: "file-exists", path: "README.md", absent: false })]),
    ]);

    expect(snapshot.tree).toBeNull();
    expect(snapshot.treeError).toBe("Repository has no commits");
  });

  it("records files beyond the 64-file read budget", async () => {
    const needed = Array.from({ length: 65 }, (_, index) => `docs/${index}.md`);

    const fixture = snapshotClient({
      treePaths: needed,
      contents: Object.fromEntries(needed.map((path) => [path, { content: `file ${path}` }])),
    });

    const practices = needed.map((path, index) =>
      practice([check({ type: "file-contains", path, text: "file" })], `practice-${index}`),
    );

    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, practices);
    expect(snapshot.files.get(needed[0])).toEqual("file docs/0.md");
    expect(snapshot.files.get(needed[64])).toEqual({ error: "Read budget exceeded" });
  });

  it("records a contents blob over 512 KB without reading its body", async () => {
    const fixture = snapshotClient({
      treePaths: ["large.txt"],
      contents: { "large.txt": { content: "", size: 512 * 1024 + 1 } },
    });

    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [
      practice([check({ type: "file-contains", path: "large.txt", text: "x" })]),
    ]);

    expect(snapshot.files.get("large.txt")).toEqual({ error: "File larger than 512 KB" });
  });

  it("leaves absent complete-tree paths unread so file checks remain definite failures", async () => {
    const fixture = snapshotClient({ treePaths: ["README.md"] });

    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [
      practice([check({ type: "file-contains", path: "missing.md", text: "x" })]),
    ]);

    expect(snapshot.files.has("missing.md")).toBe(false);

    expect(
      runCheck(check({ type: "file-contains", path: "missing.md", text: "x" }), snapshot, {}),
    ).toMatchObject({ state: "fail" });
  });

  it("keeps a missing practice source unknown before checking an absent target", async () => {
    const fixture = snapshotClient({ treePaths: ["README.md"] });

    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [
      practice([check({ type: "file-matches", path: "missing.md", source: "files/missing.md" })]),
    ]);

    expect(
      runCheck(
        check({ type: "file-matches", path: "missing.md", source: "files/missing.md" }),
        snapshot,
        {},
      ),
    ).toMatchObject({ state: "unknown" });
  });

  it("continues settings and protection reads when the commit endpoint fails", async () => {
    const fixture = snapshotClient({ commitStatus: 409, settings: { allow_squash_merge: true } });

    const snapshot = await takeSnapshot(fixture.client, snapshotRepository, [
      practice([check({ type: "setting", key: "allow_squash_merge", equals: true })]),
      practice(
        [check({ type: "branch-protection", key: "requiredLinearHistory", equals: true })],
        "protection",
      ),
    ]);

    expect(snapshot.headSha).toBeNull();
    expect(snapshot.tree).toBeNull();
    expect(snapshot.treeError).toBe("Repository has no commits");
    expect(snapshot.settings).toEqual(expect.objectContaining({ allow_squash_merge: true }));
    expect(snapshot.protection.has("main")).toBe(true);
  });
});

describe("semantic lint snapshot collection", () => {
  it("reads package-manager evidence and composite actions at the captured commit", async () => {
    const contents = {
      "package.json": { content: '{"packageManager":"pnpm@12.11.2"}' },
      "apps/web/package.json": { content: "{}" },
      ".github/workflows/ci.yml": { content: "jobs: {}" },
      "tooling/setup/action.yaml": {
        content: "runs:\n  using: composite\n  steps:\n    - uses: pnpm/action-setup@v6\n",
      },
      "scripts/unrelated.js": { content: "throw new Error('never execute')" },
      "apps/web/not-package.json": { content: '{"scripts":{"test":"npm test"}}' },
      ".github/workflows/examples/ci.yaml": { content: "jobs: [" },
      "tooling/setup/not-action.yaml": { content: "runs: [" },
    };

    const { client, calls } = snapshotClient({ treePaths: Object.keys(contents), contents });
    const manager = check({ type: "preferred-package-manager" });
    const setup = check({ type: "pnpm-setup" });
    const snapshot = await takeSnapshot(client, snapshotRepository, [practice([manager, setup])]);

    expect(runCheck(manager, snapshot, {}).state).toBe("pass");
    expect(runCheck(setup, snapshot, {})).toMatchObject({
      state: "fail",
      path: "tooling/setup/action.yaml",
    });
    const reads = calls.filter((url) => url.pathname.includes("/contents/"));
    expect(reads).toHaveLength(4);
    expect(reads.every((url) => url.searchParams.get("ref") === headSha)).toBe(true);
    expect(snapshot.files.has("scripts/unrelated.js")).toBe(false);
  });

  it("reads external lint-staged tasks at the captured commit without executing scripts", async () => {
    const contents = {
      "package.json": {
        content: JSON.stringify({
          devDependencies: { husky: "^9.1.7", "lint-staged": "^17.6.0" },
          scripts: { postinstall: "husky" },
        }),
      },
      ".husky/pre-commit": { content: "npx lint-staged\n" },
      ".lintstagedrc.yml": { content: '"*.ts": oxlint' },
      "scripts/unrelated.js": { content: "throw new Error('never execute')" },
    };

    const { client, calls } = snapshotClient({ treePaths: Object.keys(contents), contents });
    const selected = check({ type: "husky-lint-staged" });
    const snapshot = await takeSnapshot(client, snapshotRepository, [practice([selected])]);

    expect(runCheck(selected, snapshot, {}).state).toBe("pass");
    const reads = calls.filter((url) => url.pathname.includes("/contents/"));
    expect(reads).toHaveLength(3);
    expect(reads.every((url) => url.searchParams.get("ref") === headSha)).toBe(true);
    expect(snapshot.files.has("scripts/unrelated.js")).toBe(false);
  });

  it("reads the formatter and package manifest at the captured commit", async () => {
    const contents = {
      "apps/web/package.json": {
        content: JSON.stringify({ devDependencies: { tailwindcss: "^4.0.0" } }),
      },
      "apps/web/oxfmt.config.ts": {
        content: 'export { default } from "@aranlucas/oxforge/format-tailwind";',
      },
    };

    const { client, calls } = snapshotClient({ treePaths: Object.keys(contents), contents });
    const selected = check({ type: "oxforge-format", directory: "apps/web" });
    const snapshot = await takeSnapshot(client, snapshotRepository, [practice([selected])]);

    expect(runCheck(selected, snapshot, {}).state).toBe("pass");
    const reads = calls.filter((url) => url.pathname.includes("/contents/"));

    expect(reads).toHaveLength(2);
    expect(reads.every((url) => url.searchParams.get("ref") === headSha)).toBe(true);
  });

  it("follows lint policies ending in package.json while skipping manifest extensions", async () => {
    const contents = {
      "package.json": {
        content: JSON.stringify({
          devDependencies: { "@aranlucas/oxforge": "0.2.2" },
          extends: ["./unrelated.json"],
        }),
      },
      "unrelated.json": { content: "{}" },
      ".oxlintrc.json": { content: JSON.stringify({ extends: ["./policy/per-package.json"] }) },
      "policy/per-package.json": { content: JSON.stringify({ extends: ["./base.json"] }) },
      "policy/base.json": {
        content: JSON.stringify({
          extends: ["../node_modules/@aranlucas/oxforge/configs/base.json"],
        }),
      },
    };

    const { client } = snapshotClient({ treePaths: Object.keys(contents), contents });
    const selected = check({ type: "oxforge" });
    const snapshot = await takeSnapshot(client, snapshotRepository, [practice([selected])]);

    expect(snapshot.files.has("unrelated.json")).toBe(false);
    expect(snapshot.files.has("policy/base.json")).toBe(true);
    expect(runCheck(selected, snapshot, {}).state).toBe("pass");
  });

  it("follows local inherited JSONC at the pinned commit without reading plugin code", async () => {
    const shared = "./node_modules/@aranlucas/oxforge/configs/base.json";

    const contents = {
      "package.json": {
        content: JSON.stringify({ devDependencies: { "@aranlucas/oxforge": "0.2.2" } }),
      },
      ".oxlintrc.json": { content: JSON.stringify({ extends: ["./policy/base.jsonc"] }) },
      "policy/base.jsonc": { content: `{/* shared */ "extends": [".${shared}"],}` },
      "scripts/unrelated.js": { content: "throw new Error('do not execute')" },
    };

    const { client, calls } = snapshotClient({ treePaths: Object.keys(contents), contents });
    const selected = check({ type: "oxforge" });
    const snapshot = await takeSnapshot(client, snapshotRepository, [practice([selected])]);
    expect(runCheck(selected, snapshot, {}).state).toBe("pass");
    const reads = calls.filter((url) => url.pathname.includes("/contents/"));
    expect(reads).toHaveLength(3);
    expect(reads.every((url) => url.searchParams.get("ref") === headSha)).toBe(true);
  });
});

describe("semantic lint read budget", () => {
  it("reports unknown when inherited policy is beyond the shared read budget", async () => {
    const contents: NonNullable<SnapshotClientOptions["contents"]> = {};
    const checks: Check[] = [];

    for (let index = 0; index < 62; index += 1) {
      const path = `checks/${index}.json`;
      contents[path] = { content: "{}" };
      checks.push(check({ type: "file-contains", path, text: "{}" }));
    }

    contents["package.json"] = {
      content: JSON.stringify({ devDependencies: { "@aranlucas/oxforge": "0.2.2" } }),
    };
    contents[".oxlintrc.json"] = { content: JSON.stringify({ extends: ["./policy/base.json"] }) };
    contents["policy/base.json"] = {
      content: JSON.stringify({
        extends: ["../node_modules/@aranlucas/oxforge/configs/base.json"],
      }),
    };
    const { client, calls } = snapshotClient({ treePaths: Object.keys(contents), contents });
    const semantic = check({ type: "oxforge" });

    const snapshot = await takeSnapshot(client, snapshotRepository, [
      practice([...checks, semantic]),
    ]);

    expect(snapshot.files.get("policy/base.json")).toEqual({ error: "Read budget exceeded" });
    expect(runCheck(semantic, snapshot, {}).state).toBe("unknown");
    expect(calls.filter((url) => url.pathname.includes("/contents/"))).toHaveLength(64);
  });
});
