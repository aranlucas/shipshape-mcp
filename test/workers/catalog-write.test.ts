import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  assertCatalogWrite,
  CatalogWriteRefusedError,
  commitCatalogChange,
} from "@/github/catalog-write";
import { upsertRepositories } from "@/practices/store";
import { jsonResponse } from "@test/helpers/json";
import {
  CATALOG_BASE_SHA as baseSha,
  CATALOG_BASE_TREE_SHA as baseTreeSha,
  CATALOG_NEXT_COMMIT_SHA as nextCommitSha,
  CATALOG_NEXT_TREE_SHA as nextTreeSha,
  catalogGitDataResponse,
  commitMessage,
  GitDataRequestBodySchema,
  gitTreeEntries,
  huskyBaseTree,
  treeEntries,
  type RecordedGitRequest,
} from "@test/helpers/git-data";

const catalogRepo = "aranlucas/practices";

function repository() {
  return {
    fullName: catalogRepo,
    owner: "aranlucas",
    name: "practices",
    installationId: 1,
    private: true,
    archived: false,
    fork: false,
    language: "TypeScript",
    defaultBranch: "main",
    pushedAt: null,
    url: `https://github.com/${catalogRepo}`,
  };
}

beforeEach(async () => {
  await upsertRepositories(env.DB, [repository()], new Date().toISOString());
  await env.OAUTH_KV.delete("app:installation-token:1:read");
});

interface GitDataOptions {
  includeNested?: boolean;
  includeDisabled?: boolean;
  truncated?: boolean;
}

function baseTree(options: GitDataOptions) {
  return {
    truncated: options.truncated ?? false,
    tree: [
      ...huskyBaseTree.tree,
      ...(options.includeDisabled
        ? [{ path: "practices/husky/disabled", mode: "100644", type: "blob", sha: "old-marker" }]
        : []),
      ...(options.includeNested
        ? [
            { path: "practices/husky/files", mode: "040000", type: "tree", sha: "old-files-tree" },
            {
              path: "practices/husky/files/nested",
              mode: "040000",
              type: "tree",
              sha: "old-nested-tree",
            },
            {
              path: "practices/husky/files/nested/old-file",
              mode: "100644",
              type: "blob",
              sha: "old-nested-file",
            },
          ]
        : []),
      { path: "practices/other/practice.yml", mode: "100644", type: "blob", sha: "other-yaml" },
    ],
  };
}

function gitDataFetch(options: GitDataOptions = {}) {
  const requests: RecordedGitRequest[] = [];

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const path = decodeURIComponent(url.pathname);

    const body =
      request.body === null ? null : GitDataRequestBodySchema.parse(await request.json());

    requests.push({ method: request.method, path, body });

    const shared = catalogGitDataResponse(request.method, url, baseTree(options));

    if (shared) {
      return shared;
    }

    return jsonResponse(url, { message: `Unexpected ${request.method} ${path}` }, { status: 404 });
  });

  return { fetchMock, requests };
}

describe("catalog write allowlist and Git Data commits", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(["aranlucas/practices", "ARANLUCAS/Practices"])(
    "allows the configured catalog repository (%s)",
    (repo) => {
      expect(() =>
        assertCatalogWrite({ CATALOG_REPO: repo }, "aranlucas", "practices"),
      ).not.toThrow();
    },
  );

  it("allows a custom configured catalog repository case-insensitively", () => {
    expect(() =>
      assertCatalogWrite({ CATALOG_REPO: "ACME/PracticeCatalog" }, "acme", "practicecatalog"),
    ).not.toThrow();
  });

  it.each([
    ["aranlucas", "shipshape-mcp"],
    ["sidequest-labs", "practices"],
  ])("refuses writes outside the configured catalog (%s/%s)", (owner, repo) => {
    expect(() => assertCatalogWrite({ CATALOG_REPO: catalogRepo }, owner, repo)).toThrow(
      CatalogWriteRefusedError,
    );
  });

  it("refuses a write before minting a token when the stored repository is not the catalog", async () => {
    // getRepository matches case-insensitively; a stored name that differs is refused outright.
    await env.DB.prepare("UPDATE repositories SET name = ? WHERE full_name = ?")
      .bind("other", catalogRepo)
      .run();
    const { fetchMock, requests } = gitDataFetch();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      commitCatalogChange(env, { practiceId: "husky", yaml: "id: husky\n" }),
    ).rejects.toBeInstanceOf(CatalogWriteRefusedError);
    expect(requests).toEqual([]);
  });

  it("creates a practice without deleting an absent instructions file", async () => {
    const { fetchMock, requests } = gitDataFetch();
    vi.stubGlobal("fetch", fetchMock);

    await commitCatalogChange(env, {
      practiceId: "new-practice",
      yaml: "id: new-practice\n",
      instructions: null,
    });

    const entries = treeEntries(requests);

    expect(entries.map((entry) => entry.path)).toEqual(["practices/new-practice/practice.yml"]);
    expect(entries[0]?.content).toBe("id: new-practice\n");
  });

  it("commits an update through Git Data in order and never forces the ref", async () => {
    const { fetchMock, requests } = gitDataFetch();
    vi.stubGlobal("fetch", fetchMock);

    const sha = await commitCatalogChange(env, {
      practiceId: "husky",
      yaml: "version: 1\nid: husky\n",
      instructions: "Use the hook.",
      files: [{ path: "pre-commit", content: "#!/bin/sh\n" }],
    });

    expect(sha).toBe(nextCommitSha);

    const commit = requests.find(
      ({ method, path }) => method === "POST" && path.endsWith("/git/commits"),
    );

    expect(commit?.body).toMatchObject({
      message: "practice(husky): update from dashboard",
      tree: nextTreeSha,
      parents: [baseSha],
    });

    // The write token is scoped by GitHub to the catalog repository and contents:write.
    expect(requests[0]?.body).toEqual({
      repositories: ["practices"],
      permissions: { contents: "write", metadata: "read" },
    });
    expect(requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /app/installations/1/access_tokens",
      "GET /repos/aranlucas/practices",
      "GET /repos/aranlucas/practices/git/ref/heads/main",
      `GET /repos/aranlucas/practices/git/commits/${baseSha}`,
      `GET /repos/aranlucas/practices/git/trees/${baseTreeSha}`,
      "POST /repos/aranlucas/practices/git/trees",
      "POST /repos/aranlucas/practices/git/commits",
      "PATCH /repos/aranlucas/practices/git/refs/heads/main",
    ]);

    const tree = requests.find(
      ({ method, path }) => method === "POST" && path.endsWith("/git/trees"),
    );

    expect(tree?.body).toMatchObject({ base_tree: baseTreeSha });
    expect(gitTreeEntries(tree)).toEqual([
      {
        path: "practices/husky/practice.yml",
        type: "blob",
        mode: "100644",
        content: "version: 1\nid: husky\n",
      },
      {
        path: "practices/husky/instructions.md",
        type: "blob",
        mode: "100644",
        content: "Use the hook.",
      },
      {
        path: "practices/husky/files/pre-commit",
        type: "blob",
        mode: "100644",
        content: "#!/bin/sh\n",
      },
    ]);

    const ref = requests.find(
      ({ method, path }) => method === "PATCH" && path.endsWith("/git/refs/heads/main"),
    );

    expect(ref?.body).toEqual({ sha: nextCommitSha, force: false });
  }, 15_000);

  it("deletes every existing path in only the practice folder", async () => {
    const { fetchMock, requests } = gitDataFetch({ includeNested: true });
    vi.stubGlobal("fetch", fetchMock);

    await commitCatalogChange(env, { practiceId: "husky", delete: true });

    const entries = treeEntries(requests);

    expect(entries.map(({ path, sha }) => ({ path, sha }))).toEqual([
      { path: "practices/husky/practice.yml", sha: null },
      { path: "practices/husky/instructions.md", sha: null },
      { path: "practices/husky/files/pre-commit", sha: null },
      { path: "practices/husky/files/nested/old-file", sha: null },
    ]);
    expect(entries.some(({ path }) => path.startsWith("practices/other/"))).toBe(false);

    expect(commitMessage(requests)).toBe("practice(husky): delete from dashboard");

    const ref = requests.find(
      ({ method, path }) => method === "PATCH" && path.endsWith("/git/refs/heads/main"),
    );

    expect(ref?.body).toMatchObject({ force: false });
  }, 15_000);

  it("turns off a built-in by replacing its folder with a disabled marker", async () => {
    const { fetchMock, requests } = gitDataFetch({ includeDisabled: true });
    vi.stubGlobal("fetch", fetchMock);

    await commitCatalogChange(env, { practiceId: "husky", delete: true, disable: true });

    const entries = treeEntries(requests);

    const marker = entries.find(({ path }) => path === "practices/husky/disabled");
    expect(marker?.content).toContain("Turned off in Shipshape.");
    expect(entries.map(({ path, sha }) => ({ path, sha }))).toEqual([
      { path: "practices/husky/practice.yml", sha: null },
      { path: "practices/husky/instructions.md", sha: null },
      { path: "practices/husky/files/pre-commit", sha: null },
      { path: "practices/husky/disabled", sha: undefined },
    ]);

    expect(commitMessage(requests)).toBe("practice(husky): turn off built-in from dashboard");
  }, 15_000);

  it("removes a disabled marker when the practice is saved", async () => {
    const { fetchMock, requests } = gitDataFetch({ includeDisabled: true });
    vi.stubGlobal("fetch", fetchMock);

    await commitCatalogChange(env, { practiceId: "husky", yaml: "version: 1\nid: husky\n" });

    expect(treeEntries(requests)).toContainEqual(
      expect.objectContaining({ path: "practices/husky/disabled", sha: null }),
    );
  }, 15_000);

  it("preserves omitted files through the base tree", async () => {
    const { fetchMock, requests } = gitDataFetch();
    vi.stubGlobal("fetch", fetchMock);

    await commitCatalogChange(env, {
      practiceId: "husky",
      yaml: "version: 1\nid: husky\n",
    });

    const entries = treeEntries(requests);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.path).toBe("practices/husky/practice.yml");
    expect(entries[0]?.content).toBe("version: 1\nid: husky\n");
  }, 15_000);

  it("cleans up replaced nested files without emitting directory entries", async () => {
    const { fetchMock, requests } = gitDataFetch({ includeNested: true });
    vi.stubGlobal("fetch", fetchMock);

    await commitCatalogChange(env, {
      practiceId: "husky",
      files: [{ path: "new-file", content: "new\n" }],
    });

    const entries = treeEntries(requests);

    expect(entries.filter(({ sha }) => sha === null)).toEqual([
      {
        path: "practices/husky/files/pre-commit",
        mode: "100755",
        type: "blob",
        sha: null,
      },
      {
        path: "practices/husky/files/nested/old-file",
        mode: "100644",
        type: "blob",
        sha: null,
      },
    ]);
    expect(entries.some(({ type }) => type === "tree")).toBe(false);
    expect(entries).toContainEqual(
      expect.objectContaining({
        path: "practices/husky/files/new-file",
        mode: "100644",
        type: "blob",
      }),
    );
  }, 15_000);

  it("rejects a truncated recursive base tree before creating any Git Data objects", async () => {
    const { fetchMock, requests } = gitDataFetch({ truncated: true });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      commitCatalogChange(env, {
        practiceId: "husky",
        yaml: "version: 1\nid: husky\n",
      }),
    ).rejects.toThrow("Catalog tree is truncated");
    expect(
      requests.filter(
        ({ method, path }) =>
          (method === "POST" && path.includes("/git/")) ||
          (method === "PATCH" && path.includes("/git/refs/")),
      ),
    ).toEqual([]);
  }, 15_000);

  it("rejects unsafe catalog file paths before making a GitHub request", async () => {
    const { fetchMock } = gitDataFetch();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      commitCatalogChange(env, {
        practiceId: "husky",
        files: [{ path: "../outside", content: "nope" }],
      }),
    ).rejects.toThrow(/path/iu);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
