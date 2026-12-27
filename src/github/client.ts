import { Octokit } from "octokit";
import { z, type ZodType } from "zod";

import { GITHUB_API_VERSION } from "../config";
import { GitHubInputError } from "./input-error";
import { GitHubPayloadError } from "./payload-error";

export const MAX_ALLOWED_CONCURRENCY = 8;

export type GitHubOctokit = InstanceType<typeof Octokit>;

/** The HTTP status carried by an error thrown from Octokit or a GitHub fetch, if any. */
export function githubErrorStatus(cause: unknown): number | undefined {
  return z.object({ status: z.number() }).safeParse(cause).data?.status;
}

/** Values accepted by our read-only REST endpoints; transport options remain typed. */
export interface GitHubReadParameters {
  [key: string]: string | number | boolean | undefined | { signal?: AbortSignal };
}

const GITHUB_USER_AGENT = "shipshape-mcp-readiness-engine";

const GITHUB_REQUEST_TIMEOUT_MS = 8_000;

export interface GitHubClientOptions {
  /** `"bounded"` and `false` never sleep on rate limits; use one when serving a request. */
  retry?: boolean | "bounded";
  /** Deadline for each HTTP attempt. */
  timeoutMs?: number;
}

interface PaginatedResponseData {
  total_count?: unknown;
}

/** Octokit has no working timeout option: it ignores `request.timeout` and only passes `request.signal` to fetch. */
function fetchWithDeadline(
  fetch: typeof globalThis.fetch | undefined,
  timeoutMs: number,
): typeof globalThis.fetch {
  return (input, init) => {
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = init?.signal ? AbortSignal.any([deadline, init.signal]) : deadline;

    // Look the global up per call so it runs as a method and later test stubs apply.
    return fetch ? fetch(input, { ...init, signal }) : globalThis.fetch(input, { ...init, signal });
  };
}

export function createGitHubOctokit(
  auth: string,
  fetch?: typeof globalThis.fetch,
  clientOptions: GitHubClientOptions = {},
): GitHubOctokit {
  const configuration: NonNullable<ConstructorParameters<typeof Octokit>[0]> = {
    auth,
    userAgent: GITHUB_USER_AGENT,
    request: {
      fetch: fetchWithDeadline(fetch, clientOptions.timeoutMs ?? GITHUB_REQUEST_TIMEOUT_MS),
    },
  };

  if (clientOptions.retry === false) {
    configuration.retry = { enabled: false };
    configuration.throttle = { enabled: false };
  } else if (clientOptions.retry === "bounded") {
    // Retry transient server/transport failures (timeouts included) without long throttling waits.
    configuration.retry = {
      retries: 2,
      retryAfterBaseValue: 250,
      doNotRetry: Array.from({ length: 100 }, (_, index) => 400 + index),
    };
    configuration.throttle = { enabled: false };
  }

  const octokit = new Octokit(configuration);

  octokit.hook.before("request", (options) => {
    options.headers = {
      ...options.headers,
      "x-github-api-version": GITHUB_API_VERSION,
    };
  });

  return octokit;
}

function nextLink(value: string | undefined): string | null {
  for (const part of (value ?? "").split(",")) {
    const match = part.trim().match(/^<([^>]+)>;\s*rel="next"/u);

    if (match) {
      return match[1] ?? null;
    }
  }

  return null;
}

function parseGitHubResponse<T>(
  schema: ZodType<T>,
  response: Awaited<ReturnType<GitHubOctokit["request"]>>,
): T {
  const parsed = schema.safeParse(response.data);

  if (!parsed.success) {
    throw new GitHubPayloadError(
      parsed.error.issues
        .slice(0, 3)
        .map((issue) => issue.message)
        .join("; "),
    );
  }

  return parsed.data;
}

export async function octokitGet<T>(
  octokit: GitHubOctokit,
  route: `GET ${string}`,
  parameters: GitHubReadParameters,
  schema: ZodType<T>,
): Promise<T> {
  return parseGitHubResponse(schema, await octokit.request(route, parameters));
}

export async function octokitPaginate<T>(
  octokit: GitHubOctokit,
  route: `GET ${string}`,
  parameters: GitHubReadParameters,
  itemSchema: ZodType<T>,
  { maxPages, perPage }: PaginationOptions,
): Promise<PaginatedGitHubResult<T>> {
  const data: T[] = [];
  let nextUrl: string | null = null;
  let totalCount: number | null = null;
  let page = 0;

  for await (const response of octokit.paginate.iterator(route, {
    ...parameters,
    per_page: perPage,
  })) {
    page += 1;

    data.push(...parseGitHubResponse(z.array(itemSchema), response));

    // SAFETY: Octokit normalizes list responses to arrays while preserving total_count as an own property.
    const responseTotalCountValue = (response.data as PaginatedResponseData).total_count;

    const responseTotalCount =
      responseTotalCountValue === undefined
        ? null
        : z.number().int().nonnegative().safeParse(responseTotalCountValue);

    if (responseTotalCount && !responseTotalCount.success) {
      throw new GitHubPayloadError("GitHub pagination total_count must be a nonnegative integer");
    }

    if (responseTotalCount?.success) {
      if (totalCount !== null && totalCount !== responseTotalCount.data) {
        throw new GitHubPayloadError("GitHub pagination total_count changed between pages");
      }

      totalCount = responseTotalCount.data;
    }

    nextUrl = nextLink(response.headers.link);

    if (page >= maxPages) {
      break;
    }
  }

  if (page === 0) {
    throw new GitHubInputError("Pagination produced no request");
  }

  return { data, nextUrl, totalCount };
}

/** A page-limited list. `nextUrl` is set when GitHub has more pages than `maxPages` allowed. */
export type PaginatedGitHubResult<T> = {
  data: T[];
  nextUrl: string | null;
  totalCount: number | null;
};

export type PaginationOptions = { maxPages: number; perPage: number };
