import { env } from "cloudflare:test";
import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppEnv } from "@/env";
import { jsonResponse } from "@test/helpers/json";
import { repositoryNamed } from "@test/helpers/snapshot";
import { BUILT_IN_SOURCES } from "@test/helpers/no-built-in-sources";
import { bundledBuiltIns } from "@/practices/built-in";
import { parseCatalogSources } from "@/practices/catalog-definition";
import { readCatalogRow, upsertRepositories, writeCatalog } from "@/practices/store";
import * as schema from "@/practices/schema";
import {
  CatalogUnavailableError,
  loadCatalog,
  practiceSummary,
  readStoredCatalog,
} from "@/practices/catalog";

/* oxlint-disable anti-slop/require-readable-spacing */

// SAFETY: cloudflare:test supplies all runtime bindings used by the worker tests.
const appEnv = env as AppEnv;

const sha = "c0ffee0000000000000000000000000000000000";

const validYaml = `version: 1\nid: husky\ntitle: Husky\nsummary: Keep hooks\nkind: files\nchecks:\n  - type: file-exists\n    path: .husky/pre-commit\n`;

async function seedRepository(fullName: string) {
  await upsertRepositories(
    env.DB,
    [{ ...repositoryNamed(fullName), pushedAt: null }],
    new Date().toISOString(),
  );
}

describe("practice catalog", () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM catalog"),
      env.DB.prepare("DELETE FROM repositories"),
    ]);
  });

  it("updates an exact detached default without changing the saved catalog or installed overrides", async () => {
    const repo = "octo/practices";
    const id = "secret-scanning";
    const path = "practices/" + id + "/practice.yml";
    const instructions = "practices/" + id + "/instructions.md";
    // The former built-in from 1561668, including the trailing line breaks.
    const yaml =
      "version: 1\nid: secret-scanning\ntitle: Secret scanning protection\nsummary: Enable secret scanning and push protection for repository content.\nkind: settings\nchecks:\n  - type: setting\n    key: security_and_analysis.secret_scanning.status\n    equals: enabled\n  - type: setting\n    key: security_and_analysis.secret_scanning_push_protection.status\n    equals: enabled\n";
    const guide =
      "Apply this policy to non-archived, non-fork repositories. Enable both secret\nscanning and push protection in the repository's security settings, subject to\nthe GitHub plan and permissions available to the installation.\n";
    const [original] = parseCatalogSources({ [path]: yaml, [instructions]: guide });
    const replacement = yaml.replace("checks:", "appliesTo:\n  visibility: public\nchecks:");
    const layer = { repo, sha, practices: [original] };
    const loadedAt = "2026-11-03T00:00:00.000Z";

    async function assertOverride(practice: typeof original) {
      await writeCatalog(env.DB, { ...layer, practices: [practice] }, loadedAt);
      expect((await readStoredCatalog(env.DB))?.practices[0]).toMatchObject({
        origin: "override",
        yaml: practice.yaml,
        files: practice.files,
        instructions: practice.instructions,
      });
    }

    try {
      await writeCatalog(env.DB, layer, loadedAt);
      const before = await readCatalogRow(env.DB);
      expect((await readStoredCatalog(env.DB))?.practices[0].yaml).toBe(yaml);

      BUILT_IN_SOURCES[path] = replacement;
      const current = await readStoredCatalog(env.DB);
      expect(current?.practices[0]).toMatchObject({ origin: "built-in", yaml: replacement });
      expect(current?.commit).toBe(sha);
      expect(await readCatalogRow(env.DB)).toEqual(before);

      await assertOverride({ ...original, instructions: guide + "Local guidance." });
      await assertOverride({ ...original, yaml: yaml + "# local\n" });
      await assertOverride({ ...original, files: { "files/policy": "Local policy" } });
      await writeCatalog(env.DB, { ...layer, disabled: [id] }, loadedAt);
      expect((await readStoredCatalog(env.DB))?.practices).toEqual([]);
      BUILT_IN_SOURCES[path] = "invalid: true";
      await writeCatalog(env.DB, layer, loadedAt);
      expect((await readStoredCatalog(env.DB))?.practices[0].yaml).toBe(yaml);

      BUILT_IN_SOURCES[path] = replacement;
      await seedRepository(repo);
      const installed = await readStoredCatalog(env.DB);
      expect(installed?.practices[0]).toMatchObject({ origin: "override", yaml });
      expect(installed?.sha).not.toBe(current?.sha);
      expect((await readCatalogRow(env.DB))?.practices_json).toEqual(before?.practices_json);
    } finally {
      delete BUILT_IN_SOURCES[path];
      bundledBuiltIns();
    }
  });

  it("loads, sorts, parses, and persists practices while ignoring README", async () => {
    await seedRepository("aranlucas/practices");

    const blobs = {
      yml: validYaml,
      instructions: "Run pre-commit.",
      hook: "#!/bin/sh\n",
      broken: "version: 1\nid: broken\nchecks: []\n",
    };

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);

      if (request.method === "POST") {
        return Promise.resolve(
          jsonResponse(url, { token: "installation-token-1", expires_at: "2030-01-01T00:00:00Z" }),
        );
      }

      if (url.pathname === "/repos/aranlucas/practices") {
        return Promise.resolve(jsonResponse(url, { default_branch: "main" }));
      }

      if (url.pathname === "/repos/aranlucas/practices/commits/main") {
        return Promise.resolve(jsonResponse(url, { sha }));
      }

      if (url.pathname.endsWith(`/git/trees/${sha}`)) {
        return Promise.resolve(
          jsonResponse(url, {
            truncated: false,
            tree: [
              { path: "README.md", mode: "100644", type: "blob", sha: "readme", size: 4 },
              {
                path: "practices/husky/practice.yml",
                mode: "100644",
                type: "blob",
                sha: "yml",
                size: validYaml.length,
              },
              {
                path: "practices/husky/instructions.md",
                mode: "100644",
                type: "blob",
                sha: "instructions",
                size: 15,
              },
              {
                path: "practices/husky/files/.husky/pre-commit",
                mode: "100755",
                type: "blob",
                sha: "hook",
                size: 10,
              },
              {
                path: "practices/broken/practice.yml",
                mode: "100644",
                type: "blob",
                sha: "broken",
                size: 35,
              },
            ],
          }),
        );
      }

      const id = url.pathname.split("/").at(-1) ?? "";

      const blobContent =
        id === "yml"
          ? blobs.yml
          : id === "instructions"
            ? blobs.instructions
            : id === "hook"
              ? blobs.hook
              : blobs.broken;

      return Promise.resolve(
        jsonResponse(url, {
          content: btoa(blobContent),
          encoding: "base64",
          size: blobContent.length,
        }),
      );
    });

    vi.stubGlobal("fetch", fetchMock);

    const catalog = await loadCatalog(appEnv);
    expect(catalog.practices.map((practice) => practice.id)).toEqual(["broken", "husky"]);
    const husky = catalog.practices[1];
    expect(husky?.instructions).toBe("Run pre-commit.");
    expect(husky?.files["files/.husky/pre-commit"]).toBe("#!/bin/sh\n");
    expect(catalog.practices[0]?.parsed.ok).toBe(false);
    const broken = catalog.practices[0];
    assert(broken);

    expect(practiceSummary(broken)).toMatchObject({ valid: false });

    expect(await readStoredCatalog(env.DB)).toEqual(catalog);
    expect(
      fetchMock.mock.calls.some(([input]) => {
        const request = input instanceof Request ? input : new Request(input);

        return request.url.includes("README");
      }),
    ).toBe(false);
  });

  it("revalidates persisted YAML without changing source evidence or accepting invalid definitions", async () => {
    const presenceYaml = validYaml.replace(
      "type: file-exists\n    path: .husky/pre-commit",
      "type: dependency\n    name: example-package",
    );
    const oldValidation = {
      ok: false,
      id: "husky",
      issues: [
        { path: "checks.0.version", message: "Invalid input: expected string, received undefined" },
      ],
    };
    const saved = {
      repo: "aranlucas/practices",
      sha,
      practices: [
        {
          id: "husky",
          folder: "husky",
          yaml: presenceYaml,
          instructions: "Keep these instructions.",
          files: {},
          parsed: oldValidation,
        },
        {
          id: "broken",
          folder: "broken",
          yaml: "version: 1\nid: broken\nchecks: []\n",
          instructions: null,
          files: {},
          parsed: schema.parsePractice(validYaml, "husky"),
        },
      ],
    };
    await writeCatalog(env.DB, saved, "2026-10-01T12:00:00.000Z");
    const before = await readCatalogRow(env.DB);

    const loaded = await readStoredCatalog(env.DB);

    expect(loaded).toMatchObject({
      repo: saved.repo,
      sha,
      // Practices come back sorted by id, the same order loadCatalog stores.
      practices: [
        { id: "broken", parsed: { ok: false } },
        { yaml: presenceYaml, instructions: "Keep these instructions.", parsed: { ok: true } },
      ],
    });
    expect(await readCatalogRow(env.DB)).toEqual(before);
  });

  it("reports a catalog that is not installed", async () => {
    await expect(loadCatalog(appEnv)).rejects.toEqual(
      new CatalogUnavailableError("aranlucas/practices"),
    );
  });

  it("loads a custom mixed-case catalog from the case-matching inventory row", async () => {
    await seedRepository("acme/practicecatalog");

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const result = jsonResponse(url, {
        token: "installation-token-1",
        expires_at: "2030-01-01T00:00:00Z",
      });

      if (request.method === "POST") {
        return Promise.resolve(result);
      }

      if (url.pathname === "/repos/acme/practicecatalog") {
        return Promise.resolve(jsonResponse(url, { default_branch: "main" }));
      }

      if (url.pathname === "/repos/acme/practicecatalog/commits/main") {
        return Promise.resolve(jsonResponse(url, { sha }));
      }

      if (url.pathname.endsWith(`/git/trees/${sha}`)) {
        return Promise.resolve(jsonResponse(url, { truncated: false, tree: [] }));
      }

      throw new Error(`Unexpected GitHub request: ${request.method} ${request.url}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    try {
      const catalog = await loadCatalog({
        ...appEnv,
        CATALOG_REPO: "ACME/PracticeCatalog",
      });
      expect(catalog.repo).toBe("ACME/PracticeCatalog");
      expect(fetchMock.mock.calls.map(([input]) => new Request(input).url)).toContain(
        "https://api.github.com/repos/acme/practicecatalog",
      );
      expect((await readStoredCatalog(env.DB))?.repo).toBe("ACME/PracticeCatalog");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("stored catalog validation against the current bundle", () => {
  const path = "practices/husky/practice.yml";
  const saved = {
    id: "husky",
    folder: "husky",
    yaml: validYaml,
    instructions: null,
    files: {},
    parsed: schema.parsePractice(validYaml.replace("Husky", "Stale validation"), "husky"),
  };
  const layer = { repo: "octo/practices", sha, practices: [saved] };
  const loadedAt = "2026-10-01T12:00:00.000Z";

  beforeEach(() => {
    BUILT_IN_SOURCES[path] = validYaml;
    bundledBuiltIns();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete BUILT_IN_SOURCES[path];
    bundledBuiltIns();
  });

  it("reuses validation alone for matching YAML and isolates the result of each read", async () => {
    const files = { "files/hook": "local" };
    const override = { ...saved, instructions: "Local instructions", files };
    await writeCatalog(env.DB, { ...layer, practices: [override] }, loadedAt);
    const parse = vi.spyOn(schema, "parsePractice");
    const first = (await readStoredCatalog(env.DB))?.practices[0];

    assert(first?.parsed.ok);
    first.parsed.practice.checks.length = 0;
    first.files["files/hook"] = "changed";

    expect((await readStoredCatalog(env.DB))?.practices[0]).toMatchObject({
      origin: "override",
      matchesBuiltIn: false,
      instructions: "Local instructions",
      files,
      parsed: { ok: true, practice: { title: "Husky", checks: [{ type: "file-exists" }] } },
    });
    expect(parse).not.toHaveBeenCalled();
  });

  it.each([
    { input: "id", change: { id: "copy" }, valid: true },
    { input: "folder", change: { folder: "moved" }, valid: false },
    { input: "YAML whitespace", change: { yaml: validYaml + "\n" }, valid: true },
    { input: "YAML syntax", change: { yaml: "checks: [" }, valid: false },
  ])("revalidates the stored source after a change to $input", async ({ change, valid }) => {
    const practice = { ...saved, ...change };
    await writeCatalog(env.DB, { ...layer, practices: [practice] }, loadedAt);
    const parse = vi.spyOn(schema, "parsePractice");
    const catalog = await readStoredCatalog(env.DB);

    expect(parse.mock.calls).toEqual([[practice.yaml, practice.folder]]);
    expect(catalog?.practices.find((item) => item.id === practice.id)?.parsed.ok).toBe(valid);
  });

  it("preserves validation errors when a new bundle matches the unchanged row", async () => {
    const yaml = validYaml.replace("id: husky", "id: other");
    await writeCatalog(env.DB, { ...layer, practices: [{ ...saved, yaml }] }, loadedAt);
    const before = await readStoredCatalog(env.DB);
    const parse = vi.spyOn(schema, "parsePractice");

    BUILT_IN_SOURCES[path] = yaml;
    const after = await readStoredCatalog(env.DB);

    expect(after?.sha).not.toBe(before?.sha);
    expect(after?.practices[0]).toMatchObject({
      matchesBuiltIn: true,
      parsed: { ok: false, id: "other", issues: [{ path: "id" }] },
    });
    // Only the new bundle needs parsing.
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    "isolates built-ins across different repositories (disabled = %s)",
    async (disabled) => {
      const builtInOnly = { ...layer, practices: [], disabled: disabled ? ["husky"] : [] };
      await writeCatalog(env.DB, builtInOnly, loadedAt);
      const first = await readStoredCatalog(env.DB);
      const entry = (disabled ? first?.disabled : first?.practices)?.[0];

      assert(entry?.parsed.ok);
      entry.parsed.practice.title = "Changed by a caller";
      entry.files["files/extra"] = "changed";

      await writeCatalog(env.DB, { ...layer, repo: "octo/other" }, loadedAt);
      expect(await readStoredCatalog(env.DB)).toMatchObject({
        repo: "octo/other",
        commit: sha,
        practices: [
          {
            origin: "override",
            matchesBuiltIn: true,
            parsed: { ok: true, practice: { title: "Husky" } },
          },
        ],
      });
    },
  );
});
