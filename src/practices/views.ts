import type {
  CellResult,
  OverviewResponse,
  PracticeDetailResponse,
  PrioritiesResponse,
  RepoDetailResponse,
  RepoSummary,
} from "../api/contract";
import type { AppEnv } from "../env";
import { practiceSummary, readStoredCatalog } from "./catalog";
import { readExceptions } from "./exceptions";
import { rankPriorities } from "./priorities";
import {
  listRepositories,
  readAttentionResults,
  readCatalogRow,
  readResults,
  readResultSummaries,
  type EvaluatedCell,
  type StoredRepository,
  type StoredResult,
} from "./store";

type SweepRow = { last_completed_at: string | null; pending: number };

function defaultCell(): EvaluatedCell {
  return { state: "unknown", checkedAt: null, failing: 0, unknown: 0 };
}

function repoSummary(repo: StoredRepository): RepoSummary {
  return {
    fullName: repo.fullName,
    owner: repo.owner,
    name: repo.name,
    private: repo.private,
    archived: repo.archived,
    fork: repo.fork,
    language: repo.language,
    defaultBranch: repo.defaultBranch,
    pushedAt: repo.pushedAt,
    url: repo.url,
  };
}

export async function buildOverview(env: AppEnv): Promise<OverviewResponse> {
  const [catalog, row, repos, results, sweep] = await Promise.all([
    readStoredCatalog(env.DB),
    readCatalogRow(env.DB),
    listRepositories(env.DB),
    readResultSummaries(env.DB),
    env.DB.prepare("SELECT last_completed_at, pending FROM sweep WHERE id = 1").first<SweepRow>(),
  ]);

  const withException = await readExceptions(env.DB, catalog);
  const resultMap: Record<string, Record<string, CellResult>> = {};

  for (const result of results) {
    if (result.catalogSha === catalog?.sha) {
      (resultMap[result.repo] ??= {})[result.practiceId] = withException(
        result.repo,
        result.practiceId,
        result.cell,
      );
    }
  }

  return {
    // Before the first catalog load (a fresh install), the overview is empty, not an error.
    catalog: {
      repo: catalog?.repo ?? env.CATALOG_REPO,
      sha: catalog?.sha ?? null,
      loadedAt: catalog ? (row?.loaded_at ?? null) : null,
      disabled: (catalog?.disabled ?? []).map((practice) => {
        const summary = practiceSummary(practice);

        return { id: summary.id, title: summary.title, summary: summary.summary };
      }),
    },
    practices: (catalog?.practices ?? [])
      .toSorted((left, right) => left.id.localeCompare(right.id))
      .map(practiceSummary),
    repos: repos
      .toSorted((left, right) => left.fullName.localeCompare(right.fullName))
      .map(repoSummary),
    results: resultMap,
    sweep: {
      lastCompletedAt: sweep?.last_completed_at ?? null,
      pending: sweep?.pending ?? 0,
    },
  };
}

function resultFor(results: StoredResult[], practiceId: string): StoredResult | undefined {
  return results.find((result) => result.practiceId === practiceId);
}

export async function buildRepoDetail(
  env: AppEnv,
  repo: StoredRepository,
): Promise<RepoDetailResponse> {
  const [catalog, row, results] = await Promise.all([
    readStoredCatalog(env.DB),
    readCatalogRow(env.DB),
    readResults(env.DB, repo.fullName),
  ]);

  const withException = await readExceptions(env.DB, catalog);
  const latestHeadSha = results.find((result) => result.headSha !== null)?.headSha ?? null;

  return {
    catalog: { sha: catalog?.sha ?? null, loadedAt: catalog ? (row?.loaded_at ?? null) : null },
    repo: repoSummary(repo),
    headSha: latestHeadSha,
    practices: (catalog?.practices ?? [])
      .toSorted((left, right) => left.id.localeCompare(right.id))
      .map((practice) => {
        const stored = resultFor(results, practice.id);
        const result = stored?.catalogSha === catalog?.sha ? stored : undefined;

        return {
          practice: practiceSummary(practice),
          result: withException(repo.fullName, practice.id, result?.cell ?? defaultCell()),
          checks: result?.checks ?? [],
          headSha: result?.headSha ?? null,
          catalogSha: result?.catalogSha ?? null,
        };
      }),
  };
}

export interface PriorityOptions {
  owner?: string;
  limit?: number;
}

export async function buildPriorities(
  env: AppEnv,
  options: PriorityOptions = {},
): Promise<PrioritiesResponse> {
  const [catalog, row, repos] = await Promise.all([
    readStoredCatalog(env.DB),
    readCatalogRow(env.DB),
    listRepositories(env.DB),
  ]);

  const [results, withException] = await Promise.all([
    catalog ? readAttentionResults(env.DB, catalog.sha) : [],
    readExceptions(env.DB, catalog),
  ]);

  return {
    catalog: { sha: catalog?.sha ?? null, loadedAt: catalog ? (row?.loaded_at ?? null) : null },
    ...rankPriorities({
      practices: (catalog?.practices ?? []).map(practiceSummary),
      repos: repos.map(repoSummary),
      results: results.map((result) => ({
        ...result,
        cell: withException(result.repo, result.practiceId, result.cell),
      })),
      ...options,
    }),
  };
}

export class PracticeNotFoundError extends Error {
  constructor() {
    super("Practice not found");
  }
}

export async function buildPracticeDetail(
  env: AppEnv,
  practiceId: string,
): Promise<PracticeDetailResponse> {
  const catalog = await readStoredCatalog(env.DB);
  const practice = catalog?.practices.find((candidate) => candidate.id === practiceId);

  if (!practice) {
    throw new PracticeNotFoundError();
  }

  const [repos, results, withException] = await Promise.all([
    listRepositories(env.DB),
    readResultSummaries(env.DB),
    readExceptions(env.DB, catalog),
  ]);

  const counts: PracticeDetailResponse["counts"] = {
    pass: 0,
    fail: 0,
    accepted: 0,
    unknown: 0,
    not_applicable: 0,
  };

  const exceptions: PracticeDetailResponse["exceptions"] = [];

  for (const repo of repos) {
    const result = results.find(
      (candidate) =>
        candidate.repo === repo.fullName &&
        candidate.practiceId === practiceId &&
        candidate.catalogSha === catalog?.sha,
    );

    const { state, exception } = withException(
      repo.fullName,
      practiceId,
      result?.cell ?? defaultCell(),
    );

    counts[state] += 1;

    if (exception) {
      exceptions.push({ repo: repo.fullName, state, exception });
    }
  }

  const files = Object.entries(practice.files)
    .filter(([path]) => path.startsWith("files/"))
    .map(([path, content]) => ({ path: path.slice("files/".length), content }))
    .toSorted((left, right) => left.path.localeCompare(right.path));

  return {
    practice: practiceSummary(practice),
    yaml: practice.yaml,
    instructions: practice.instructions,
    files,
    counts,
    exceptions,
  };
}
