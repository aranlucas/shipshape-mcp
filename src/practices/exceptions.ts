import { createHash } from "node:crypto";

import type { AcceptedException, CellResult, ExceptionStatus } from "../api/contract";
import type { Catalog, CatalogPractice } from "./catalog-definition";
import type { EvaluatedCell } from "./store";

/** A failing check, identified by its position in the practice's checks. */
export interface FailingCheck {
  position: number;
  label: string;
}

export interface StoredException {
  reason: string;
  until: string | null;
  practiceVersion: string;
  acceptedChecks: number[];
  acceptedAt: string;
}

/** The UTC day an end date is compared with. */
export function utcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Identifies what a practice demands: its checks and the templates they compare
 * against. Wording, instructions and applicability can change without creating
 * a new kind of failure, so they don't reopen an accepted one.
 */
export function practiceVersion(practice: CatalogPractice): string | null {
  if (!practice.parsed.ok) {
    return null;
  }

  const { checks } = practice.parsed.practice;

  const templates = checks.map((check) =>
    check.type === "file-matches" ? (practice.files[check.source] ?? null) : null,
  );

  return createHash("sha256")
    .update(JSON.stringify([checks, templates]))
    .digest("hex");
}

interface ExceptionContext {
  cell: EvaluatedCell;
  failing: FailingCheck[];
  practiceVersion: string | null;
  today: string;
}

/**
 * Shows a stored result through its exception. Only a failure can be accepted:
 * unknown evidence stays unknown, and a pass makes the exception unnecessary.
 * The status is worked out on every read, so an end date needs no job to pass.
 */
export function applyException(stored: StoredException, context: ExceptionContext): CellResult {
  const { cell } = context;
  const accepted = new Set(stored.acceptedChecks);
  const added = context.failing.filter(({ position }) => !accepted.has(position));
  let status: ExceptionStatus = "active";

  if (!cell.checkedAt || cell.state === "unknown") {
    status = "unverified";
  } else if (cell.state !== "fail") {
    status = "not_needed";
  } else if (stored.until !== null && stored.until < context.today) {
    status = "expired";
  } else if (stored.practiceVersion !== context.practiceVersion) {
    status = "practice_changed";
  } else if (added.length > 0) {
    status = "new_failures";
  }

  const exception: AcceptedException = {
    reason: stored.reason,
    until: stored.until,
    acceptedAt: stored.acceptedAt,
    status,
  };

  if (status === "new_failures") {
    exception.newFailures = added.map(({ label }) => label);
  }

  return { ...cell, state: status === "active" ? "accepted" : cell.state, exception };
}

interface ExceptionRow {
  repo_full_name: string;
  practice_id: string;
  reason: string;
  until: string | null;
  practice_version: string;
  accepted_checks_json: string;
  accepted_at: string;
  failing_json: string;
}

export type ExceptionView = (repo: string, practiceId: string, cell: EvaluatedCell) => CellResult;

/** Loads exceptions once and returns how each stored result should be shown. */
export async function readExceptions(
  db: D1Database,
  catalog: Catalog | null,
  today = utcDay(),
): Promise<ExceptionView> {
  // Evidence is read only for accepted pairs, and only the labels that failed.
  const { results } = await db
    .prepare(
      `SELECT e.repo_full_name, e.practice_id, e.reason, e.until, e.practice_version,
              e.accepted_checks_json, e.accepted_at,
              (SELECT json_group_array(json_object(
                        'position', item.key, 'label', json_extract(item.value, '$.label')))
               FROM results r, json_each(r.checks_json) item
               WHERE r.repo_full_name = e.repo_full_name AND r.practice_id = e.practice_id
                 AND json_extract(item.value, '$.state') = 'fail') AS failing_json
       FROM accepted_exceptions e`,
    )
    .all<ExceptionRow>();

  const rows = new Map(results.map((row) => [`${row.repo_full_name}\n${row.practice_id}`, row]));
  const accepted = new Set(results.map((row) => row.practice_id));

  const versions = new Map(
    (catalog?.practices ?? [])
      .filter((practice) => accepted.has(practice.id))
      .map((practice) => [practice.id, practiceVersion(practice)]),
  );

  return (repo, practiceId, cell) => {
    const row = rows.get(`${repo}\n${practiceId}`);

    if (!row) {
      return cell;
    }

    return applyException(
      {
        reason: row.reason,
        until: row.until,
        practiceVersion: row.practice_version,
        // SAFETY: saveException writes this column as an array of json_each positions.
        acceptedChecks: JSON.parse(row.accepted_checks_json) as number[],
        acceptedAt: row.accepted_at,
      },
      {
        cell,
        // SAFETY: the query above builds this array from position and label pairs.
        failing: JSON.parse(row.failing_json) as FailingCheck[],
        practiceVersion: versions.get(practiceId) ?? null,
        today,
      },
    );
  };
}

export interface ExceptionInput {
  repo: string;
  practice: CatalogPractice;
  catalogSha: string;
  /** Check time of the failure the owner reviewed. */
  checkedAt: string;
  reason: string;
  until: string | null;
}

/**
 * Accepts the checks failing now. The guard and the write are one statement, so
 * a result that stopped failing or was checked again is never accepted unseen.
 */
export async function saveException(
  db: D1Database,
  input: ExceptionInput,
): Promise<AcceptedException | null> {
  const version = practiceVersion(input.practice);

  if (version === null) {
    return null;
  }

  const acceptedAt = new Date().toISOString();

  const { meta } = await db
    .prepare(
      `INSERT INTO accepted_exceptions
         (repo_full_name, practice_id, reason, until, practice_version, accepted_checks_json, accepted_at)
       SELECT repo_full_name, practice_id, ?, ?, ?,
              (SELECT json_group_array(key) FROM json_each(results.checks_json)
               WHERE json_extract(value, '$.state') = 'fail'), ?
       FROM results
       WHERE repo_full_name = ? AND practice_id = ? AND state = 'fail'
         AND catalog_sha = ? AND checked_at = ?
       ON CONFLICT(repo_full_name, practice_id) DO UPDATE SET
         reason = excluded.reason,
         until = excluded.until,
         practice_version = excluded.practice_version,
         accepted_checks_json = excluded.accepted_checks_json,
         accepted_at = excluded.accepted_at`,
    )
    .bind(
      input.reason,
      input.until,
      version,
      acceptedAt,
      input.repo,
      input.practice.id,
      input.catalogSha,
      input.checkedAt,
    )
    .run();

  return meta.changes === 0
    ? null
    : { reason: input.reason, until: input.until, acceptedAt, status: "active" };
}

export async function deleteException(
  db: D1Database,
  repo: string,
  practiceId: string,
): Promise<boolean> {
  const { meta } = await db
    .prepare("DELETE FROM accepted_exceptions WHERE repo_full_name = ? AND practice_id = ?")
    .bind(repo, practiceId)
    .run();

  return meta.changes > 0;
}
