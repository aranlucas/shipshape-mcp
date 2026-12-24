import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it } from "vitest";

import type { CheckResult, PracticeState } from "@/api/contract";
import type { AppEnv } from "@/env";
import worker from "@/index";
import { createPracticesServer } from "@/mcp";
import { parsePractice } from "@/practices/schema";
import {
  deleteRepositoriesNotIn,
  upsertRepositories,
  writeCatalog,
  writeResults,
  type StoredRepository,
} from "@/practices/store";
import { createSession, SESSION_COOKIE_NAME } from "@/web/session";
import {
  ApiErrorResponseSchema,
  OverviewResponseSchema,
  PracticeDetailResponseSchema,
  PrioritiesResponseSchema,
  RemoveExceptionResponseSchema,
  RepoDetailResponseSchema,
  SaveExceptionResponseSchema,
} from "@test/helpers/contract-schemas";
import { parseJson } from "@test/helpers/json";

// SAFETY: cloudflare:test supplies the configured Worker bindings used by the API.
const appEnv = env as AppEnv;

const ORIGIN = "https://shipshape-mcp.aranlucas.workers.dev";

const PAIR = "/app/api/repos/aranlucas/go-tool/exceptions/husky";

const CHECKED_AT = "2026-12-20T12:00:00.000Z";

const yaml = `version: 1
id: husky
title: Husky hooks
summary: Keep hooks configured
kind: files
checks:
  - type: file-exists
    path: .husky/pre-commit
  - type: file-exists
    path: package.json
`;

function repository(fullName: string): StoredRepository {
  const [owner = "owner", name = "repo"] = fullName.split("/");

  return {
    fullName,
    owner,
    name,
    installationId: 1,
    private: false,
    archived: false,
    fork: false,
    language: "Go",
    defaultBranch: "main",
    pushedAt: null,
    url: `https://github.com/${fullName}`,
  };
}

const REPOSITORIES = ["aranlucas/go-tool", "aranlucas/web-app"].map(repository);

async function publishCatalog(sha: string, source = yaml) {
  await writeCatalog(
    appEnv.DB,
    {
      repo: "aranlucas/practices",
      sha,
      practices: [
        {
          id: "husky",
          folder: "husky",
          yaml: source,
          instructions: null,
          files: {},
          parsed: parsePractice(source, "husky"),
        },
      ],
    },
    CHECKED_AT,
  );
}

type CheckStates = [hook: CheckResult["state"], manifest: CheckResult["state"]];

/** Stores what an evaluation of both checks would have recorded. */
async function evaluated(
  repo: string,
  state: PracticeState,
  states: CheckStates,
  { sha = "a", checkedAt = CHECKED_AT } = {},
) {
  const labels = [".husky/pre-commit exists", "package.json exists"];

  await writeResults(appEnv.DB, [
    {
      repo,
      practiceId: "husky",
      cell: {
        state,
        checkedAt,
        failing: states.filter((item) => item === "fail").length,
        unknown: states.filter((item) => item === "unknown").length,
      },
      checks: states.map((item, index) => ({
        type: "file-exists",
        label: labels[index] ?? "",
        state: item,
        path: null,
        expected: null,
        actual: null,
        detail: null,
      })),
      headSha: "b".repeat(40),
      catalogSha: sha.repeat(40),
    },
  ]);
}

interface RequestOptions {
  authenticated?: boolean;
  origin?: string;
  env?: AppEnv;
}

async function request(
  method: string,
  path: string,
  body?: Record<string, string | null>,
  options: RequestOptions = {},
): Promise<Response> {
  const headers = new Headers({ origin: options.origin ?? ORIGIN });

  if (options.authenticated !== false) {
    const secret = await createSession(appEnv.OAUTH_KV, {
      login: "aranlucas",
      userId: 1001,
      subject: "auth-user-1",
    });

    headers.set("cookie", `${SESSION_COOKIE_NAME}=${secret}`);
  }

  const ctx = createExecutionContext();

  const response = await worker.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers,
      ...(body && { body: JSON.stringify(body) }),
    }),
    options.env ?? appEnv,
    ctx,
  );

  await waitOnExecutionContext(ctx);

  return response;
}

const acceptance = { reason: "Go CLI, no hooks", until: null, checkedAt: CHECKED_AT };

function accept(body: Partial<Record<keyof typeof acceptance, string | null>> = {}) {
  return request("PUT", PAIR, { ...acceptance, ...body });
}

async function overviewCell() {
  const overview = OverviewResponseSchema.parse(
    await parseJson(await request("GET", "/app/api/overview")),
  );

  return overview.results["aranlucas/go-tool"]?.husky;
}

async function priorities() {
  return PrioritiesResponseSchema.parse(
    await parseJson(await request("GET", "/app/api/priorities")),
  );
}

function storedCount() {
  return appEnv.DB.prepare("SELECT COUNT(*) AS count FROM accepted_exceptions").first("count");
}

beforeEach(async () => {
  await appEnv.DB.batch(
    ["accepted_exceptions", "results", "catalog", "repositories"].map((table) =>
      appEnv.DB.prepare(`DELETE FROM ${table}`),
    ),
  );
  await upsertRepositories(appEnv.DB, REPOSITORIES, CHECKED_AT);
  await publishCatalog("a".repeat(40));
  await evaluated("aranlucas/go-tool", "fail", ["fail", "pass"]);
  await evaluated("aranlucas/web-app", "fail", ["fail", "pass"]);
});

describe("accepting a failure", () => {
  it("shows it as accepted with its reason everywhere and keeps it out of the ranking", async () => {
    const response = await accept({ reason: "  Go CLI, no hooks ", until: "2999-01-31" });
    expect(response.status).toBe(200);

    const { exception } = SaveExceptionResponseSchema.parse(await parseJson(response));
    expect(exception).toMatchObject({
      reason: "Go CLI, no hooks",
      until: "2999-01-31",
      status: "active",
    });

    expect(await overviewCell()).toMatchObject({ state: "accepted", failing: 1, exception });

    const detail = RepoDetailResponseSchema.parse(
      await parseJson(await request("GET", "/app/api/repos/aranlucas/go-tool")),
    );

    expect(detail.practices[0]?.result).toMatchObject({ state: "accepted", exception });
    expect(detail.practices[0]?.checks[0]?.state).toBe("fail");

    const practice = PracticeDetailResponseSchema.parse(
      await parseJson(await request("GET", "/app/api/practices/husky")),
    );

    expect(practice.counts).toEqual({
      pass: 0,
      fail: 1,
      accepted: 1,
      unknown: 0,
      not_applicable: 0,
    });
    expect(practice.exceptions).toEqual([
      { repo: "aranlucas/go-tool", state: "accepted", exception },
    ]);

    const ranked = await priorities();
    expect(ranked.actions[0]?.repos.map(({ fullName }) => fullName)).toEqual(["aranlucas/web-app"]);
    expect(ranked.accepted[0]?.repos).toMatchObject([{ fullName: "aranlucas/go-tool", exception }]);
  });

  it("replaces the reason and end date on edit, and counts the failure again on removal", async () => {
    await accept({ until: "2999-01-31" });
    expect((await accept({ reason: "Rewriting it in Rust" })).status).toBe(200);
    expect(await overviewCell()).toMatchObject({
      state: "accepted",
      exception: { reason: "Rewriting it in Rust", until: null },
    });

    const removed = await request("DELETE", PAIR);
    expect(RemoveExceptionResponseSchema.parse(await parseJson(removed))).toEqual({
      removed: true,
    });

    const cell = await overviewCell();
    expect(cell?.state).toBe("fail");
    expect(cell?.exception).toBeUndefined();
    expect((await priorities()).actions[0]?.repos).toHaveLength(2);
  });

  it("refuses unknown evidence, a pass and a failure checked again since it was reviewed", async () => {
    const refused = await accept({ checkedAt: "2026-12-19T12:00:00.000Z" });
    expect(refused.status).toBe(409);
    expect(ApiErrorResponseSchema.parse(await parseJson(refused)).error).toContain("changed");

    await evaluated("aranlucas/go-tool", "unknown", ["unknown", "pass"]);
    expect((await accept()).status).toBe(409);

    await evaluated("aranlucas/go-tool", "pass", ["pass", "pass"]);
    expect((await accept()).status).toBe(409);
    expect(await storedCount()).toBe(0);
  });

  it("refuses a failure recorded against an earlier catalog", async () => {
    await publishCatalog("c".repeat(40));
    expect((await accept()).status).toBe(409);
  });

  it.each([
    ["reason", { reason: "   " }],
    ["until", { until: "2026-02-30" }],
    ["until", { until: "2020-01-01" }],
  ])("rejects an invalid %s", async (path, body) => {
    const response = await accept(body);
    expect(response.status).toBe(400);
    expect(ApiErrorResponseSchema.parse(await parseJson(response)).issues?.[0]?.path).toBe(path);
    expect(await storedCount()).toBe(0);
  });

  it("returns 404 for an unknown repository or practice", async () => {
    const paths = [PAIR.replace("go-tool", "missing"), PAIR.replace("husky", "missing")];
    const responses = await Promise.all(paths.map((path) => request("PUT", path, acceptance)));
    expect(responses.map(({ status }) => status)).toEqual([404, 404]);
  });

  it.each([
    ["a signed-out request", 401, { authenticated: false }],
    ["another origin", 403, { origin: "https://evil.example" }],
    ["a preview", 403, { env: { ...appEnv, PREVIEW_READ_ONLY: "true" } }],
  ])("refuses to accept or remove from %s", async (_name, status, options) => {
    await accept();
    expect((await request("PUT", PAIR, { ...acceptance, reason: "x" }, options)).status).toBe(
      status,
    );
    expect((await request("DELETE", PAIR, undefined, options)).status).toBe(status);
    expect((await overviewCell())?.exception?.reason).toBe(acceptance.reason);
  });
});

describe("an accepted failure over time", () => {
  beforeEach(async () => {
    await accept({ until: "2999-01-31" });
  });

  it("counts again by itself once the end date passes", async () => {
    await appEnv.DB.prepare("UPDATE accepted_exceptions SET until = '2026-01-31'").run();
    expect(await overviewCell()).toMatchObject({
      state: "fail",
      exception: { status: "expired", reason: acceptance.reason },
    });

    const ranked = await priorities();
    expect(ranked.accepted).toEqual([]);
    expect(ranked.actions[0]?.repos[0]).toMatchObject({
      fullName: "aranlucas/go-tool",
      exception: { status: "expired" },
    });
  });

  it("reports the exception as no longer needed when the repository passes", async () => {
    await evaluated("aranlucas/go-tool", "pass", ["pass", "pass"]);
    expect(await overviewCell()).toMatchObject({
      state: "pass",
      exception: { status: "not_needed" },
    });

    const ranked = await priorities();
    expect(ranked.accepted).toEqual([]);
    expect(ranked.notNeeded[0]?.repos[0]?.fullName).toBe("aranlucas/go-tool");
  });

  it("stays unknown while evidence is unavailable and accepts the same failure afterwards", async () => {
    await evaluated("aranlucas/go-tool", "unknown", ["unknown", "pass"]);
    expect(await overviewCell()).toMatchObject({
      state: "unknown",
      exception: { status: "unverified" },
    });

    await evaluated("aranlucas/go-tool", "fail", ["fail", "pass"]);
    expect((await overviewCell())?.state).toBe("accepted");
  });

  it("counts again when another check starts failing, until it is accepted again", async () => {
    const checkedAt = "2026-12-21T12:00:00.000Z";
    await evaluated("aranlucas/go-tool", "fail", ["fail", "fail"], { checkedAt });
    expect(await overviewCell()).toMatchObject({
      state: "fail",
      exception: { status: "new_failures", newFailures: ["package.json exists"] },
    });

    expect((await accept({ checkedAt })).status).toBe(200);
    expect((await overviewCell())?.state).toBe("accepted");
  });

  it("counts again when the practice's checks change, but not when its wording does", async () => {
    await publishCatalog("c".repeat(40), yaml.replace("title: Husky hooks", "title: Git hooks"));
    await evaluated("aranlucas/go-tool", "fail", ["fail", "pass"], { sha: "c" });
    expect((await overviewCell())?.state).toBe("accepted");

    await publishCatalog("d".repeat(40), yaml.replace(".husky/pre-commit", ".husky/pre-push"));
    await evaluated("aranlucas/go-tool", "fail", ["fail", "pass"], { sha: "d" });
    expect(await overviewCell()).toMatchObject({
      state: "fail",
      exception: { status: "practice_changed", reason: acceptance.reason },
    });
  });

  it("keeps the reason while a repository is missing from the inventory", async () => {
    await deleteRepositoriesNotIn(appEnv.DB, 1, ["aranlucas/web-app"]);
    expect((await priorities()).accepted).toEqual([]);

    await upsertRepositories(appEnv.DB, REPOSITORIES, CHECKED_AT);
    await evaluated("aranlucas/go-tool", "fail", ["fail", "pass"]);
    expect((await overviewCell())?.exception?.reason).toBe(acceptance.reason);
  });

  it("tells MCP clients about accepted failures without listing them as failing", async () => {
    const server = createPracticesServer(appEnv);
    const client = new Client({ name: "exceptions", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    const overview = async (state: string) => {
      const result = await client.callTool({ name: "practices_overview", arguments: { state } });

      return OverviewResponseSchema.parse(result.structuredContent).results;
    };

    try {
      expect(Object.keys(await overview("fail"))).toEqual(["aranlucas/web-app"]);
      expect((await overview("accepted"))["aranlucas/go-tool"]?.husky?.exception?.reason).toBe(
        acceptance.reason,
      );
    } finally {
      await client.close();
      await server.close();
    }
  });
});
