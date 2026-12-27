/**
 * Dashboard API contract shared by the Worker (/app/api) and the UI.
 */

/** What an evaluation found. */
export type PracticeState = "pass" | "fail" | "unknown" | "not_applicable";

/** What a result counts as: `accepted` is a failure the owner decided to live with. */
export type ResultState = PracticeState | "accepted";

/**
 * built-in: ships with Shipshape (catalog-seed/). override: the catalog
 * repository's copy replaces the built-in. custom: only in the catalog repository.
 */
export type PracticeOrigin = "built-in" | "override" | "custom";

export interface PracticeSummary {
  id: string;
  title: string;
  summary: string;
  kind: "files" | "settings";
  valid: boolean;
  error: string | null; // validation error, if invalid
  origin: PracticeOrigin;
  matchesBuiltIn: boolean; // an override identical to its built-in, which stops it receiving updates
}

export interface RepoSummary {
  fullName: string; // "owner/name"
  owner: string;
  name: string;
  private: boolean;
  archived: boolean;
  fork: boolean;
  language: string | null;
  defaultBranch: string;
  pushedAt: string | null; // ISO
  url: string; // html_url
}

/**
 * active: the failure is accepted. Every other status leaves the result as evaluated.
 * not_needed: the repository passes or the practice no longer applies.
 * expired: the end date passed. practice_changed: its checks or templates changed.
 * new_failures: checks fail that did not when the failure was accepted.
 * unverified: there is no current failure to accept, because evidence is unavailable.
 */
export type ExceptionStatus =
  | "active"
  | "not_needed"
  | "expired"
  | "practice_changed"
  | "new_failures"
  | "unverified";

/** The owner's decision to accept a practice failing in one repository. */
export interface AcceptedException {
  reason: string;
  until: string | null; // last accepted day, YYYY-MM-DD in UTC; null = no end date
  acceptedAt: string; // ISO; when it was last saved
  status: ExceptionStatus;
  newFailures?: string[]; // labels of the checks behind new_failures
}

export interface CellResult {
  state: ResultState;
  checkedAt: string | null; // ISO; null = never evaluated
  failing: number; // count of failing checks
  unknown: number;
  retrying?: boolean; // a temporary evaluation failure is queued for another attempt
  exception?: AcceptedException; // present whatever its status, until the owner removes it
}

export interface CheckResult {
  type: string;
  label: string;
  state: "pass" | "fail" | "unknown";
  path: string | null;
  expected: string | null;
  actual: string | null;
  detail: string | null;
  /** Present and true when `path` was not in the evaluated tree. */
  pathMissing?: true;
}

export interface DisabledPractice {
  id: string;
  title: string;
  summary: string;
}

// GET /app/api/overview
export interface OverviewResponse {
  catalog: {
    repo: string;
    sha: string | null;
    loadedAt: string | null;
    disabled: DisabledPractice[]; // built-in practices the catalog repository turns off
  };
  practices: PracticeSummary[];
  repos: RepoSummary[];
  results: Record<string, Record<string, CellResult>>; // [fullName][practiceId]
  sweep: { lastCompletedAt: string | null; pending: number };
}

// GET /app/api/repos/:owner/:name
export interface RepoDetailResponse {
  catalog: Pick<OverviewResponse["catalog"], "sha" | "loadedAt">;
  repo: RepoSummary;
  headSha: string | null;
  practices: Array<{
    practice: PracticeSummary;
    result: CellResult;
    checks: CheckResult[];
    headSha: string | null; // immutable source of this practice evaluation
    catalogSha: string | null;
  }>;
}

// GET /app/api/practices/:id
export interface PracticeDetailResponse {
  practice: PracticeSummary;
  yaml: string; // raw practice.yml
  instructions: string | null; // raw instructions.md
  files: Array<{ path: string; content: string }>; // files/ tree
  counts: Record<ResultState, number>; // accepted failures are not in fail or pass
  exceptions: Array<{ repo: string; state: ResultState; exception: AcceptedException }>;
}

/** One repository behind a priority, with the stored checks that put it there. */
export interface PriorityRepo {
  fullName: string;
  url: string;
  checkedAt: string; // ISO; when the evidence was recorded
  checks: CheckResult[]; // only checks in the finding's state (fail or unknown)
  exception?: AcceptedException; // on a ranked failure: why it is no longer accepted
}

/** A practice that active repositories fail, grouped across the portfolio. */
export interface PriorityAction {
  practice: PracticeSummary;
  repos: PriorityRepo[]; // active repositories failing it, by name
  evaluated: number; // active repositories that pass or count as failing; accepted ones are neither
}

/** A practice Shipshape couldn't check; never ranked against failures. */
export interface UnknownFinding {
  practice: PracticeSummary;
  repos: PriorityRepo[];
}

/** Repositories whose failure of a practice was accepted, each with its reason. */
export interface ExceptionFinding {
  practice: PracticeSummary;
  repos: Array<PriorityRepo & { exception: AcceptedException }>;
}

// GET /app/api/priorities?owner=&limit=
export interface PrioritiesResponse {
  catalog: Pick<OverviewResponse["catalog"], "sha" | "loadedAt">;
  // Most active repositories affected first; settings before file changes on a tie.
  actions: PriorityAction[];
  remaining: number; // ranked actions left out by the limit
  unknown: UnknownFinding[];
  accepted: ExceptionFinding[]; // failures left out of the ranking on purpose
  notNeeded: ExceptionFinding[]; // exceptions to remove: the repository passes or is exempt
  unchecked: number; // active repositories not yet checked against every valid practice
  excluded: number; // forks and archived repositories left out of the ranking
}

// PUT /app/api/practices/:id   body: { yaml, instructions?, files? }
// → 200 CatalogWriteResponse | 400 { error, issues?: Array<{path: string; message: string}> }
// DELETE /app/api/practices/:id → 200 CatalogWriteResponse
//   custom practice: removes its folder. Built-in: replaces its folder with a `disabled` marker.
// POST /app/api/practices/:id/reset → 200 CatalogWriteResponse
//   removes the catalog folder of a built-in, undoing an override or turning it back on.
// PUT /app/api/repos/:owner/:name/exceptions/:practiceId   body: SaveExceptionRequest
// → 200 SaveExceptionResponse | 400 | 404 | 409 when the reviewed failure is no longer current
// DELETE /app/api/repos/:owner/:name/exceptions/:practiceId → 200 { removed: boolean }
// POST /app/api/refresh  body: { repo?: "owner/name" } → 202 { queued: number }

export interface SavePracticeRequest {
  /** Only the new-practice form sets this. Edits may override built-ins. */
  createOnly?: true;
  yaml: string;
  instructions?: string | null;
  files?: Array<{ path: string; content: string }>;
}

/** Accepts the current failure, or replaces the reason and end date it was accepted with. */
export interface SaveExceptionRequest {
  reason: string;
  until: string | null; // YYYY-MM-DD, today (UTC) or later
  checkedAt: string; // the failing result's checkedAt, so only reviewed evidence is accepted
}

export interface SaveExceptionResponse {
  exception: AcceptedException;
}

export interface RemoveExceptionResponse {
  removed: boolean;
}

export interface CatalogWriteResponse {
  catalogSha: string;
  reloadPending?: boolean;
}

export interface ApiErrorResponse {
  error: string;
  issues?: Array<{ path: string; message: string }>;
}

export interface RefreshRequest {
  repo?: string;
}

export interface RefreshResponse {
  queued: number;
}
