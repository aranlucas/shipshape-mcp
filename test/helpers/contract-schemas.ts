import { z } from "zod";

const resultState = z.enum(["pass", "fail", "accepted", "unknown", "not_applicable"]);

const acceptedException = z.strictObject({
  reason: z.string(),
  until: z.string().nullable(),
  acceptedAt: z.string(),
  status: z.enum([
    "active",
    "not_needed",
    "expired",
    "practice_changed",
    "new_failures",
    "unverified",
  ]),
  newFailures: z.array(z.string()).optional(),
});

const practiceSummary = z.strictObject({
  id: z.string(),
  title: z.string(),
  summary: z.string(),
  kind: z.enum(["files", "settings"]),
  valid: z.boolean(),
  error: z.string().nullable(),
  origin: z.enum(["built-in", "override", "custom"]),
  matchesBuiltIn: z.boolean(),
});

const repoSummary = z.strictObject({
  fullName: z.string(),
  owner: z.string(),
  name: z.string(),
  private: z.boolean(),
  archived: z.boolean(),
  fork: z.boolean(),
  language: z.string().nullable(),
  defaultBranch: z.string(),
  pushedAt: z.string().nullable(),
  url: z.string(),
});

const cellResult = z.strictObject({
  state: resultState,
  checkedAt: z.string().nullable(),
  failing: z.number(),
  unknown: z.number(),
  retrying: z.boolean().optional(),
  exception: acceptedException.optional(),
});

const checkResult = z.strictObject({
  type: z.string(),
  label: z.string(),
  state: z.enum(["pass", "fail", "unknown"]),
  path: z.string().nullable(),
  expected: z.string().nullable(),
  actual: z.string().nullable(),
  detail: z.string().nullable(),
  pathMissing: z.literal(true).optional(),
});

export const OverviewResponseSchema = z.strictObject({
  catalog: z.strictObject({
    repo: z.string(),
    sha: z.string().nullable(),
    loadedAt: z.string().nullable(),
    disabled: z.array(z.strictObject({ id: z.string(), title: z.string(), summary: z.string() })),
  }),
  practices: z.array(practiceSummary),
  repos: z.array(repoSummary),
  results: z.record(z.string(), z.record(z.string(), cellResult)),
  sweep: z.strictObject({ lastCompletedAt: z.string().nullable(), pending: z.number() }),
});

export const RepoDetailResponseSchema = z.strictObject({
  catalog: z.strictObject({ sha: z.string().nullable(), loadedAt: z.string().nullable() }),
  repo: repoSummary,
  headSha: z.string().nullable(),
  practices: z.array(
    z.strictObject({
      practice: practiceSummary,
      result: cellResult,
      checks: z.array(checkResult),
      headSha: z.string().nullable(),
      catalogSha: z.string().nullable(),
    }),
  ),
});

export const PracticeDetailResponseSchema = z.strictObject({
  practice: practiceSummary,
  yaml: z.string(),
  instructions: z.string().nullable(),
  files: z.array(z.strictObject({ path: z.string(), content: z.string() })),
  counts: z.strictObject({
    pass: z.number(),
    fail: z.number(),
    accepted: z.number(),
    unknown: z.number(),
    not_applicable: z.number(),
  }),
  exceptions: z.array(
    z.strictObject({ repo: z.string(), state: resultState, exception: acceptedException }),
  ),
});

export const ApiErrorResponseSchema = z.strictObject({
  error: z.string(),
  issues: z.array(z.strictObject({ path: z.string(), message: z.string() })).optional(),
});

export const CatalogWriteResponseSchema = z.strictObject({
  catalogSha: z.string(),
  reloadPending: z.boolean().optional(),
});

export const RefreshResponseSchema = z.strictObject({ queued: z.number() });

const priorityRepo = z.strictObject({
  fullName: z.string(),
  url: z.string(),
  checkedAt: z.string(),
  checks: z.array(checkResult),
  exception: acceptedException.optional(),
});

const exceptionFindings = z.array(
  z.strictObject({
    practice: practiceSummary,
    repos: z.array(priorityRepo.extend({ exception: acceptedException })),
  }),
);

export const SaveExceptionResponseSchema = z.strictObject({ exception: acceptedException });

export const RemoveExceptionResponseSchema = z.strictObject({ removed: z.boolean() });

export const PrioritiesResponseSchema = z.strictObject({
  catalog: z.strictObject({ sha: z.string().nullable(), loadedAt: z.string().nullable() }),
  actions: z.array(
    z.strictObject({
      practice: practiceSummary,
      repos: z.array(priorityRepo),
      evaluated: z.number(),
    }),
  ),
  remaining: z.number(),
  unknown: z.array(z.strictObject({ practice: practiceSummary, repos: z.array(priorityRepo) })),
  accepted: exceptionFindings,
  notNeeded: exceptionFindings,
  unchecked: z.number(),
  excluded: z.number(),
});
