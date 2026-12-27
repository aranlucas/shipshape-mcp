/* oxlint-disable anti-slop/require-readable-spacing, anti-slop/require-safety-comment-for-type-assertion */

import { env } from "cloudflare:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";

import { repositoryNamed } from "@test/helpers/snapshot";
import type { AppEnv } from "@/env";
import { createPracticesServer } from "@/mcp";
import { saveException } from "@/practices/exceptions";
import {
  upsertRepositories,
  writeCatalog,
  writeResults,
  type StoredRepository,
} from "@/practices/store";
import {
  OverviewResponseSchema,
  PracticeDetailResponseSchema,
  PrioritiesResponseSchema,
  RepoDetailResponseSchema,
} from "@test/helpers/contract-schemas";
import { brokenYaml, practice, validYaml } from "@test/helpers/practice-fixtures";

const appEnv = env as AppEnv;
const catalogSha = "a".repeat(40);

function repository(fullName: string): StoredRepository {
  return { ...repositoryNamed(fullName), pushedAt: "2026-10-15T12:00:00.000Z" };
}

async function seed() {
  await appEnv.DB.batch([
    appEnv.DB.prepare("DELETE FROM accepted_exceptions"),
    appEnv.DB.prepare("DELETE FROM results"),
    appEnv.DB.prepare("DELETE FROM catalog"),
    appEnv.DB.prepare("DELETE FROM repositories"),
    appEnv.DB.prepare("UPDATE sweep SET pending = 0, last_completed_at = NULL WHERE id = 1"),
  ]);

  await upsertRepositories(
    appEnv.DB,
    [repository("aranlucas/alpha"), repository("aranlucas/zeta"), repository("other/repo")],
    "2026-10-15T12:00:00.000Z",
  );
  await writeCatalog(
    appEnv.DB,
    {
      repo: "aranlucas/practices",
      sha: catalogSha,
      practices: [
        practice("husky", validYaml, { "files/pre-commit": "#!/bin/sh\n" }),
        practice("broken", brokenYaml),
      ],
    },
    "2026-10-15T12:00:00.000Z",
  );
  await writeResults(appEnv.DB, [
    {
      repo: "aranlucas/alpha",
      practiceId: "husky",
      cell: { state: "fail", checkedAt: "2026-10-15T12:30:00.000Z", failing: 1, unknown: 0 },
      checks: [],
      headSha: "h".repeat(40),
      catalogSha,
    },
    {
      repo: "aranlucas/zeta",
      practiceId: "broken",
      cell: { state: "unknown", checkedAt: null, failing: 0, unknown: 1 },
      checks: [],
      headSha: null,
      catalogSha,
    },
  ]);
}

async function connect() {
  const server = createPracticesServer(appEnv);
  const client = new Client({ name: "offline-practices", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await server.connect(serverTransport);
  await client.connect(clientTransport);
  onTestFinished(async () => {
    await client.close();
    await server.close();
  });

  return { client };
}

function jsonPayload(result: Awaited<ReturnType<Client["callTool"]>>) {
  expect(result.isError).not.toBe(true);
  expect(result.content).toHaveLength(1);
  expect(result.content[0]?.type).toBe("text");
  const text = result.content[0]?.type === "text" ? result.content[0].text : "";
  expect(result.structuredContent).toEqual(JSON.parse(text));
  return result.structuredContent;
}

describe("practice MCP tools", () => {
  beforeEach(seed);

  it("lists exactly four read-only tools with structured JSON text results", async () => {
    const { client } = await connect();

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).toSorted()).toEqual([
      "maintenance_priorities",
      "practice_detail",
      "practices_overview",
      "repo_practices",
    ]);
    for (const tool of tools) {
      expect(tool.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      });
    }

    const result = await client.callTool({ name: "practices_overview", arguments: {} });
    const payload = OverviewResponseSchema.parse(jsonPayload(result));
    expect(payload.catalog).toEqual({
      repo: "aranlucas/practices",
      sha: catalogSha,
      loadedAt: "2026-10-15T12:00:00.000Z",
      disabled: [],
    });
  });

  it("filters overview repos and cells by owner and state", async () => {
    const { client } = await connect();

    const result = await client.callTool({
      name: "practices_overview",
      arguments: { owner: "aranlucas", state: "fail" },
    });
    const payload = OverviewResponseSchema.parse(jsonPayload(result));

    expect(payload.repos.map((repo) => repo.fullName)).toEqual(["aranlucas/alpha"]);
    expect(Object.keys(payload.results)).toEqual(["aranlucas/alpha"]);
    expect(payload.results["aranlucas/alpha"]?.husky?.state).toBe("fail");
  });

  it("ranks failing practices across repositories and scopes them by owner and limit", async () => {
    await writeResults(appEnv.DB, [
      {
        repo: "other/repo",
        practiceId: "husky",
        cell: { state: "fail", checkedAt: "2026-10-15T12:40:00.000Z", failing: 1, unknown: 0 },
        checks: [],
        headSha: "o".repeat(40),
        catalogSha,
      },
    ]);
    const { client } = await connect();

    const all = PrioritiesResponseSchema.parse(
      jsonPayload(await client.callTool({ name: "maintenance_priorities", arguments: {} })),
    );
    expect(all.catalog.sha).toBe(catalogSha);
    expect(all.actions.map((action) => action.practice.id)).toEqual(["husky"]);
    expect(all.actions[0]?.repos.map((repo) => repo.fullName)).toEqual([
      "aranlucas/alpha",
      "other/repo",
    ]);

    const scoped = PrioritiesResponseSchema.parse(
      jsonPayload(
        await client.callTool({
          name: "maintenance_priorities",
          arguments: { owner: "ARANLUCAS" },
        }),
      ),
    );
    expect(scoped.actions[0]?.repos.map((repo) => repo.fullName)).toEqual(["aranlucas/alpha"]);

    const invalid = await client.callTool({
      name: "maintenance_priorities",
      arguments: { limit: 0 },
    });
    expect(invalid.isError).toBe(true);
  });

  it("returns strict repo and practice detail contracts and maps unknown repos to tool errors", async () => {
    const { client } = await connect();

    const repo = await client.callTool({
      name: "repo_practices",
      arguments: { owner: "aranlucas", repo: "alpha" },
    });
    const repoPayload = RepoDetailResponseSchema.parse(jsonPayload(repo));
    expect(repoPayload.repo.fullName).toBe("aranlucas/alpha");

    const detail = await client.callTool({
      name: "practice_detail",
      arguments: { id: "husky" },
    });
    const detailPayload = PracticeDetailResponseSchema.parse(jsonPayload(detail));
    expect(detailPayload.practice.id).toBe("husky");

    const missing = await client.callTool({
      name: "repo_practices",
      arguments: { owner: "aranlucas", repo: "missing" },
    });
    expect(missing.isError).toBe(true);
    expect(missing.content).toEqual([{ type: "text", text: "Repository not found" }]);
  });

  it("counts only the requested practice's current results in tracked repositories", async () => {
    const husky = practice("husky", validYaml);
    const checkedAt = "2026-10-15T12:30:00.000Z";
    const failingCheck = {
      type: "file-exists",
      label: "Hook exists",
      state: "fail" as const,
      path: ".husky/pre-commit",
      expected: null,
      actual: null,
      detail: null,
    };
    const result = (
      repo: string,
      practiceId: string,
      state: "pass" | "fail" | "not_applicable",
      sha = catalogSha,
    ) => ({
      repo,
      practiceId,
      cell: { state, checkedAt, failing: state === "fail" ? 1 : 0, unknown: 0 },
      checks: state === "fail" ? [failingCheck] : [],
      headSha: "h".repeat(40),
      catalogSha: sha,
    });
    const stale = "b".repeat(40);

    await upsertRepositories(
      appEnv.DB,
      ["accepted", "excluded", "stale"].map((name) => repository(`aranlucas/${name}`)),
      checkedAt,
    );
    await writeResults(appEnv.DB, [
      result("aranlucas/accepted", "husky", "fail"),
      result("aranlucas/excluded", "husky", "not_applicable"),
      result("aranlucas/stale", "husky", "pass", stale),
      result("other/repo", "husky", "pass"),
      // Neither another practice nor an untracked repository may be counted.
      result("aranlucas/zeta", "broken", "pass"),
      result("aranlucas/untracked", "husky", "pass"),
    ]);
    const exception = await saveException(appEnv.DB, {
      repo: "aranlucas/accepted",
      practice: husky,
      catalogSha,
      checkedAt,
      reason: "Throwaway project",
      until: null,
    });
    const { client } = await connect();

    const detail = PracticeDetailResponseSchema.parse(
      jsonPayload(await client.callTool({ name: "practice_detail", arguments: { id: "husky" } })),
    );

    // alpha fails; zeta was never checked and stale was checked against another catalog.
    expect(detail.counts).toEqual({
      pass: 1,
      fail: 1,
      accepted: 1,
      unknown: 2,
      not_applicable: 1,
    });
    expect(detail.exceptions).toEqual([
      { repo: "aranlucas/accepted", state: "accepted", exception },
    ]);
  });
});
