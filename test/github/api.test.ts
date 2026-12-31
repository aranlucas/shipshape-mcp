import { advanceRetryTimers } from "@test/helpers/retry-timers";
import { Octokit } from "octokit";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { GITHUB_API_VERSION } from "@/config";
import { createGitHubOctokit, octokitGet, octokitPaginate } from "@/github/client";
import { GitHubPayloadError } from "@/github/payload-error";
import { GitHubRepositorySchema, RepositoryCoordinatesSchema } from "@/github/schemas";
import { repository } from "@test/helpers/github-fixtures";

const AbortReasonSchema = z.object({ name: z.string(), message: z.string() });

/** A stalled connection: no response ever arrives, but the request can still be aborted. */
function stalledFetch(_input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal;

    // Like fetch, reject with the abort reason; copied so it is an Error in this test realm.
    const abort = () => {
      const reason = AbortReasonSchema.safeParse(signal?.reason).data;
      const error = new Error(reason?.message ?? "This operation was aborted");
      error.name = reason?.name ?? "AbortError";
      reject(error);
    };

    if (signal?.aborted) {
      abort();

      return;
    }

    signal?.addEventListener("abort", abort, { once: true });
  });
}

describe("GitHub API boundaries", () => {
  it("accepts the verification Worker fixture in installation inventories", () => {
    expect(GitHubRepositorySchema.parse(repository)).toMatchObject({
      full_name: "octo/demo",
      default_branch: "main",
    });
  });

  it("recovers a transient 500 with bounded retries", async () => {
    advanceRetryTimers();

    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ message: "temporary failure" }, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ id: 42 }));

    const client = createGitHubOctokit("token", fetcher, { retry: "bounded" });

    await expect(
      octokitGet(client, "GET /items", {}, z.object({ id: z.number() })),
    ).resolves.toEqual({ id: 42 });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([500, 502, 503, 504, 401, 403, 404, 409, 422, 429])(
    "bounds retries for HTTP %s without retrying permission or feature errors",
    async (status) => {
      advanceRetryTimers();

      const fetcher = vi.fn(() =>
        Promise.resolve(Response.json({ message: "unavailable" }, { status })),
      );

      const client = createGitHubOctokit("token", fetcher, { retry: "bounded" });

      await expect(
        octokitGet(client, "GET /items", {}, z.object({ id: z.number() })),
      ).rejects.toMatchObject({ status });
      expect(fetcher).toHaveBeenCalledTimes(status >= 500 ? 3 : 1);
    },
  );

  it("does not replay catalog writes with retries disabled after HTTP 500", async () => {
    const fetcher = vi.fn(() =>
      Promise.resolve(Response.json({ message: "temporary failure" }, { status: 500 })),
    );

    const client = createGitHubOctokit("token", fetcher, { retry: false });

    await expect(
      client.request("POST /repos/{owner}/{repo}/git/commits", {
        owner: "octo",
        repo: "practices",
        message: "Update practice",
        tree: "a".repeat(40),
      }),
    ).rejects.toMatchObject({ status: 500 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("gives up on a GitHub request that never responds", async () => {
    const fetcher = vi.fn(stalledFetch);
    const client = createGitHubOctokit("token", fetcher, { retry: false, timeoutMs: 20 });

    const failure = client.request("GET /items");

    await expect(failure).rejects.toMatchObject({ status: 500 });
    await expect(failure).rejects.toHaveProperty("cause.name", "TimeoutError");
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("gives every retry attempt its own deadline", async () => {
    advanceRetryTimers();

    const fetcher = vi
      .fn(stalledFetch)
      .mockImplementationOnce(stalledFetch)
      .mockResolvedValueOnce(Response.json({ id: 42 }));

    const client = createGitHubOctokit("token", fetcher, { retry: "bounded", timeoutMs: 20 });

    await expect(
      octokitGet(client, "GET /items", {}, z.object({ id: z.number() })),
    ).resolves.toEqual({ id: 42 });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("still honors a caller's abort signal", async () => {
    const controller = new AbortController();
    const client = createGitHubOctokit("token", stalledFetch, { retry: false });

    const pending = client.request("GET /items", { request: { signal: controller.signal } });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("uses shared Zod schemas for repository coordinates", () => {
    expect(RepositoryCoordinatesSchema.parse({ owner: "octo", repo: "demo.js" })).toEqual({
      owner: "octo",
      repo: "demo.js",
    });
    expect(() => RepositoryCoordinatesSchema.parse({ owner: "../octo", repo: "demo" })).toThrow(
      z.ZodError,
    );

    // GitHub allows repository names that start with a dot, underscore or hyphen.
    for (const repo of [".github", "_x", "-y"]) {
      expect(RepositoryCoordinatesSchema.parse({ owner: "octo", repo }).repo).toBe(repo);
    }

    for (const repo of [".", "..", "a/b", "a b", ""]) {
      expect(() => RepositoryCoordinatesSchema.parse({ owner: "octo", repo })).toThrow(z.ZodError);
    }
  });

  it("turns invalid GitHub payloads into a boundary error", async () => {
    const client = createGitHubOctokit("test-token", () =>
      Promise.resolve(Response.json({ id: "42" })),
    );

    await expect(
      octokitGet(client, "GET /items", {}, z.object({ id: z.number() })),
    ).rejects.toThrow(GitHubPayloadError);
  });

  it("uses Octokit pagination while honoring the page cap", async () => {
    const fetcher = vi.fn((input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      const page = Number(url.searchParams.get("page") ?? "1");

      const response = new Response(JSON.stringify([{ id: page }]), {
        headers: {
          "content-type": "application/json",
          link: `<https://api.github.com/items?page=${page + 1}>; rel="next"`,
        },
      });

      Object.defineProperty(response, "url", { value: url.toString() });

      return Promise.resolve(response);
    });

    const octokit = new Octokit({ request: { fetch: fetcher } });

    const result = await octokitPaginate(octokit, "GET /items", {}, z.object({ id: z.number() }), {
      maxPages: 2,
      perPage: 1,
    });

    expect(result.data).toEqual([{ id: 1 }, { id: 2 }]);
    // The page cap stopped before the end, so callers can tell the list is truncated.
    expect(result.nextUrl).toBe("https://api.github.com/items?page=3");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("sends the pinned GitHub REST API version on Octokit requests", async () => {
    let apiVersion: string | null = null;

    const fetcher = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      apiVersion = new Headers(init?.headers).get("x-github-api-version");
      const url = new URL(input instanceof Request ? input.url : input.toString());

      const response = new Response(JSON.stringify({ login: "octo" }), {
        headers: { "content-type": "application/json" },
      });

      Object.defineProperty(response, "url", { value: url.toString() });

      return Promise.resolve(response);
    });

    const octokit = createGitHubOctokit("token", fetcher);

    await octokitGet(octokit, "GET /user", {}, z.object({ login: z.string() }));
    expect(fetcher).toHaveBeenCalledOnce();
    expect(apiVersion).toBe(GITHUB_API_VERSION);
  });
});
