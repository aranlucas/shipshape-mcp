import { Hono } from "hono";
import { z } from "zod";

import type {
  ApiErrorResponse,
  CatalogWriteResponse,
  OverviewResponse,
  PracticeDetailResponse,
  PrioritiesResponse,
  RemoveExceptionResponse,
  RepoDetailResponse,
  SaveExceptionResponse,
} from "./contract";
import type { AppEnv } from "../env";
import { RESERVED_PRACTICE_ID } from "../dashboard-routes";
import { logger } from "../logger";
import { syncInventory } from "../inventory/sync";
import { CatalogWriteRefusedError, commitCatalogChange } from "../github/catalog-write";
import type { GitHubClientOptions } from "../github/client";
import { GitHubOwnerInputSchema, RepositoryCoordinatesSchema } from "../github/schemas";
import { enqueueRepositories, requeueIfBuiltInsChanged } from "../queue";
import {
  loadCatalog,
  readStoredCatalog,
  type Catalog,
  type CatalogPractice,
} from "../practices/catalog";
import { PracticeAlreadyExistsError } from "../practices/catalog-definition";
import { deleteException, saveException, utcDay } from "../practices/exceptions";
import {
  buildOverview,
  buildPracticeDetail,
  buildPriorities,
  buildRepoDetail,
  PracticeNotFoundError,
} from "../practices/views";
import type { ConfigDocument } from "../practices/config-value";
import { parsePractice, PracticeIdSchema, RepoPath } from "../practices/schema";
import { getRepository, listRepositories, type StoredRepository } from "../practices/store";

const SavePracticeSchema = z.strictObject({
  createOnly: z.literal(true).optional(),
  yaml: z.string(),
  instructions: z.string().nullable().optional(),
  files: z.array(z.strictObject({ path: z.string(), content: z.string() })).optional(),
});

const SaveExceptionSchema = z.strictObject({
  reason: z.string().trim().min(1, "Say why this failure is accepted").max(500),
  until: z.iso
    .date()
    .refine((day) => day >= utcDay(), "Choose today or a later date")
    .nullable(),
  checkedAt: z.string(),
});

const RefreshRepositorySchema = z
  .string()
  .regex(/^[^/]+\/[^/]+$/u, "Enter a repository as owner/name")
  .refine((value) => {
    const [owner, repo] = value.split("/");

    return RepositoryCoordinatesSchema.safeParse({ owner, repo }).success;
  }, "Enter a valid repository as owner/name");

const RefreshSchema = z.strictObject({ repo: RefreshRepositorySchema.optional() });

const PrioritiesQuerySchema = z.strictObject({
  owner: GitHubOwnerInputSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

interface ApiEnv {
  Bindings: AppEnv;
}

type ApiIssue = NonNullable<ApiErrorResponse["issues"]>[number];

type ApiResponseBody =
  | ApiErrorResponse
  | OverviewResponse
  | RepoDetailResponse
  | PracticeDetailResponse
  | PrioritiesResponse
  | CatalogWriteResponse
  | SaveExceptionResponse
  | RemoveExceptionResponse
  | { queued: number };

function json(body: ApiResponseBody, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function errorResponse(error: string, status: number, issues?: ApiIssue[]) {
  const body: ApiErrorResponse = issues === undefined ? { error } : { error, issues };

  return json(body, status);
}

async function readJson(request: Request): Promise<ConfigDocument> {
  try {
    return z.record(z.string(), z.json()).parse(JSON.parse(await request.text()));
  } catch {
    throw new ResponseError("Invalid JSON body", 400);
  }
}

class ResponseError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function isKnownPractice(catalog: Catalog, id: string): CatalogPractice | undefined {
  return catalog.practices.find((practice) => practice.id === id);
}

// A dashboard request fails fast instead of sleeping through a GitHub rate-limit window.
const SERVING_REQUEST: GitHubClientOptions = { retry: "bounded" };

// Results from an older catalog are hidden, so re-evaluate now instead of waiting for the push webhook.
async function finishCatalogWrite(env: AppEnv, catalogSha: string): Promise<Response> {
  try {
    await loadCatalog(env, SERVING_REQUEST);
    await enqueueRepositories(env, await listRepositories(env.DB), "catalog");
  } catch (error) {
    // The push webhook can retry this work. The commit itself already succeeded.
    logger.warn(
      { catalogSha, category: error instanceof Error ? error.name : "unknown" },
      "catalog_reload_pending",
    );

    return json({ catalogSha, reloadPending: true });
  }

  return json({ catalogSha });
}

async function handleSave(env: AppEnv, request: Request, practiceId: string): Promise<Response> {
  const body = SavePracticeSchema.parse(await readJson(request));

  if (practiceId === RESERVED_PRACTICE_ID) {
    return errorResponse("Practice is invalid", 400, [
      { path: "id", message: `"${RESERVED_PRACTICE_ID}" is reserved for the new-practice page` },
    ]);
  }

  const parsed = parsePractice(body.yaml, practiceId);

  if (!parsed.ok) {
    return errorResponse("Practice is invalid", 400, parsed.issues);
  }

  if (body.files !== undefined) {
    const seen = new Set<string>();

    for (const file of body.files) {
      const normalizedPath = `files/${file.path}`;

      if (!RepoPath.safeParse(file.path).success || seen.has(normalizedPath)) {
        return errorResponse("Practice is invalid", 400, [
          { path: "files", message: "Every file path must be unique and repository-relative" },
        ]);
      }

      seen.add(normalizedPath);
    }
  }

  const catalogSha = await commitCatalogChange(env, {
    practiceId,
    ...body,
  });

  return finishCatalogWrite(env, catalogSha);
}

async function handleDelete(env: AppEnv, practiceId: string): Promise<Response> {
  const catalog = await readStoredCatalog(env.DB);
  const practice = catalog ? isKnownPractice(catalog, practiceId) : undefined;

  if (!practice) {
    throw new ResponseError("Practice not found", 404);
  }

  // A built-in would reappear if its folder were only deleted, so leave a marker.
  const catalogSha = await commitCatalogChange(env, {
    practiceId,
    delete: true,
    disable: (practice.origin ?? "custom") !== "custom",
  });

  return finishCatalogWrite(env, catalogSha);
}

/** Removes the catalog folder of a built-in: undoes an override or turns it back on. */
async function handleReset(env: AppEnv, practiceId: string): Promise<Response> {
  const catalog = await readStoredCatalog(env.DB);

  const resettable =
    catalog !== null &&
    (catalog.practices.some(
      (practice) => practice.id === practiceId && practice.origin === "override",
    ) ||
      catalog.disabled.some((practice) => practice.id === practiceId));

  if (!resettable) {
    throw new ResponseError("No catalog copy of this built-in practice to remove", 404);
  }

  const catalogSha = await commitCatalogChange(env, { practiceId, delete: true });

  return finishCatalogWrite(env, catalogSha);
}

async function requireRepository(env: AppEnv, fullName: string): Promise<StoredRepository> {
  const repo = await getRepository(env.DB, fullName);

  if (!repo) {
    throw new ResponseError("Repository not found", 404);
  }

  return repo;
}

async function handleSaveException(
  env: AppEnv,
  request: Request,
  fullName: string,
  practiceId: string,
): Promise<Response> {
  const body = SaveExceptionSchema.parse(await readJson(request));

  const [repo, catalog] = await Promise.all([
    requireRepository(env, fullName),
    readStoredCatalog(env.DB),
  ]);

  const practice = catalog ? isKnownPractice(catalog, practiceId) : undefined;

  if (!catalog || !practice) {
    throw new ResponseError("Practice not found", 404);
  }

  const exception = await saveException(env.DB, {
    ...body,
    repo: repo.fullName,
    practice,
    catalogSha: catalog.sha,
  });

  if (!exception) {
    throw new ResponseError(
      "This result changed since you opened it. Only a current failure can be accepted, so review the latest result first.",
      409,
    );
  }

  return json({ exception });
}

async function handleRefresh(env: AppEnv, request: Request): Promise<Response> {
  const body = RefreshSchema.parse(await readJson(request));

  let repos =
    body.repo !== undefined
      ? [await getRepository(env.DB, body.repo)].filter(
          (repo): repo is StoredRepository => repo !== null,
        )
      : await listRepositories(env.DB);

  if (body.repo === undefined && repos.length === 0) {
    repos = await syncInventory(env, SERVING_REQUEST);

    if (repos.length === 0) {
      throw new ResponseError(
        "No repositories are accessible through the GitHub App. Check its installations.",
        409,
      );
    }

    await loadCatalog(env, SERVING_REQUEST);
  }

  if (body.repo && repos.length === 0) {
    throw new ResponseError("Repository not found", 404);
  }

  return json({ queued: await enqueueRepositories(env, repos, "manual") }, 202);
}

function safeFailure(error: Error): Response {
  if (error instanceof ResponseError) {
    return errorResponse(error.message, error.status);
  }

  if (error instanceof PracticeNotFoundError) {
    return errorResponse(error.message, 404);
  }

  if (error instanceof z.ZodError) {
    return errorResponse(
      "Invalid request",
      400,
      error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    );
  }

  if (error instanceof PracticeAlreadyExistsError) {
    return errorResponse(error.message, 409);
  }

  if (error instanceof CatalogWriteRefusedError) {
    return errorResponse("Catalog write refused", 403);
  }

  return errorResponse("Dashboard API unavailable", 500);
}

const api = new Hono<ApiEnv>().basePath("/app/api");

api.onError(safeFailure);

api.notFound(() => errorResponse("Not found", 404));

api.get("/overview", async (c) => {
  await requeueIfBuiltInsChanged(c.env);

  return json(await buildOverview(c.env));
});

api.get("/priorities", async (c) => {
  return json(await buildPriorities(c.env, PrioritiesQuerySchema.parse(c.req.query())));
});

api.get("/repos/:owner/:name", async (c) => {
  const repo = await requireRepository(c.env, `${c.req.param("owner")}/${c.req.param("name")}`);

  return json(await buildRepoDetail(c.env, repo));
});

api.put("/repos/:owner/:name/exceptions/:practiceId", (c) =>
  handleSaveException(
    c.env,
    c.req.raw,
    `${c.req.param("owner")}/${c.req.param("name")}`,
    PracticeIdSchema.parse(c.req.param("practiceId")),
  ),
);

api.delete("/repos/:owner/:name/exceptions/:practiceId", async (c) => {
  const practiceId = PracticeIdSchema.parse(c.req.param("practiceId"));
  const repo = await requireRepository(c.env, `${c.req.param("owner")}/${c.req.param("name")}`);

  return json({ removed: await deleteException(c.env.DB, repo.fullName, practiceId) });
});

api.get("/practices/:practiceId", async (c) => {
  const practiceId = PracticeIdSchema.parse(c.req.param("practiceId"));

  return json(await buildPracticeDetail(c.env, practiceId));
});

api.put("/practices/:practiceId", (c) =>
  handleSave(c.env, c.req.raw, PracticeIdSchema.parse(c.req.param("practiceId"))),
);

api.delete("/practices/:practiceId", (c) =>
  handleDelete(c.env, PracticeIdSchema.parse(c.req.param("practiceId"))),
);

api.post("/practices/:practiceId/reset", (c) =>
  handleReset(c.env, PracticeIdSchema.parse(c.req.param("practiceId"))),
);

api.post("/refresh", (c) => handleRefresh(c.env, c.req.raw));

export async function apiHandler(request: Request, env: AppEnv): Promise<Response> {
  if (env.PREVIEW_READ_ONLY === "true" && request.method !== "GET" && request.method !== "HEAD") {
    return errorResponse("Preview is read-only", 403);
  }

  try {
    return await api.fetch(request, env);
  } catch (error) {
    // Hono's onError handles Error instances; keep non-Error throws behind the same safe response.
    return safeFailure(error instanceof Error ? error : new Error("Dashboard API unavailable"));
  }
}
