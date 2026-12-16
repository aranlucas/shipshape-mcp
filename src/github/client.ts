import { Octokit } from "octokit";
import { z, type ZodType } from "zod";

import { GITHUB_API_VERSION } from "../config";
import { GitHubInputError } from "./input-error";
import { GitHubPayloadError } from "./payload-error";
import type { GitHubResponseMetadata } from "./schemas";

const DEFAULT_MAX_PAGES = 5;

const MAX_ALLOWED_PAGES = 20;

const DEFAULT_PER_PAGE = 50;

const MAX_PER_PAGE = 100;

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

function boundedInteger(
  value: number | undefined,
  fallback: number,
  maximum: number,
  name: string,
): number {
  const result = value ?? fallback;

  if (!Number.isInteger(result) || result <= 0) {
    throw new GitHubInputError(`${name} must be a positive integer`);
  }

  return Math.min(result, maximum);
}

function links(value: string | undefined) {
  let nextUrl: string | null = null;
  let previousUrl: string | null = null;

  if (!value) {
    return { nextUrl, previousUrl };
  }

  for (const part of value.split(",")) {
    const match = part.trim().match(/^<([^>]+)>;\s*rel="([^"]+)"/u);

    if (match?.[2] === "next") {
      nextUrl = match[1] ?? null;
    }

    if (match?.[2] === "prev") {
      previousUrl = match[1] ?? null;
    }
  }

  return { nextUrl, previousUrl };
}

const headerNumber = (value: string | undefined): number | null => {
  if (!value || !/^\d+(?:\.\d+)?$/u.test(value.trim())) {
    return null;
  }

  const parsed = Number(value);

  return Number.isFinite(parsed) ? parsed : null;
};

function responseMetadata(response: MetadataResponse): GitHubResponseMetadata {
  const pagination = links(String(response.headers.link ?? "") || undefined);

  return {
    url: response.url,
    status: response.status,
    etag: response.headers.etag ? String(response.headers.etag) : null,
    notModified: response.status === 304,
    requestId: response.headers["x-github-request-id"]
      ? String(response.headers["x-github-request-id"])
      : null,
    rateLimit: {
      limit: headerNumber(String(response.headers["x-ratelimit-limit"] ?? "")),
      remaining: headerNumber(String(response.headers["x-ratelimit-remaining"] ?? "")),
      used: headerNumber(String(response.headers["x-ratelimit-used"] ?? "")),
      resetAt: headerNumber(String(response.headers["x-ratelimit-reset"] ?? "")),
      retryAfterSeconds: headerNumber(String(response.headers["retry-after"] ?? "")),
    },
    nextUrl: pagination.nextUrl,
    previousUrl: pagination.previousUrl,
  };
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
): Promise<GitHubResult<T>> {
  const response = await octokit.request(route, parameters);

  return {
    data: parseGitHubResponse(schema, response),
    metadata: responseMetadata(response),
  };
}

/** Share effective bounds with the observation report, including clamped limits. */
function paginationLimits(options: PaginationOptions = {}) {
  const maxPages = boundedInteger(
    options.maxPages,
    DEFAULT_MAX_PAGES,
    MAX_ALLOWED_PAGES,
    "maxPages",
  );

  const perPage = boundedInteger(options.perPage, DEFAULT_PER_PAGE, MAX_PER_PAGE, "perPage");

  return { maxPages, perPage };
}

export async function octokitPaginate<T>(
  octokit: GitHubOctokit,
  route: `GET ${string}`,
  parameters: GitHubReadParameters,
  itemSchema: ZodType<T>,
  options: PaginationOptions = {},
): Promise<PaginatedGitHubResult<T>> {
  const { maxPages, perPage } = paginationLimits(options);
  const data: T[] = [];
  let metadata: GitHubResponseMetadata | null = null;
  let totalCount: number | null = null;
  let page = 0;

  for await (const response of octokit.paginate.iterator(route, {
    ...parameters,
    per_page: perPage,
  })) {
    page += 1;

    const pageSchema = z
      .union([
        z.array(itemSchema),
        z.object({ workflow_runs: z.array(itemSchema) }),
        z.object({ total_count: z.number(), repositories: z.array(itemSchema) }),
      ])
      .transform((value) => {
        if (Array.isArray(value)) {
          return value;
        }

        if ("workflow_runs" in value) {
          return value.workflow_runs;
        }

        return value.repositories;
      });

    data.push(...parseGitHubResponse(pageSchema, response));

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

    metadata = responseMetadata(response);

    if (page >= maxPages) {
      break;
    }
  }

  if (!metadata) {
    throw new GitHubInputError("Pagination produced no request");
  }

  return { data, metadata, totalCount };
}

type MetadataResponse = {
  url: string;
  status: number;
  headers: Record<string, string | number | undefined>;
};

export type GitHubResult<T> = { data: T; metadata: GitHubResponseMetadata };

export type PaginatedGitHubResult<T> = GitHubResult<T[]> & { totalCount: number | null };

export type PaginationOptions = { maxPages?: number; perPage?: number };
