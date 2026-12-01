import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type {
  CheckResult,
  OverviewResponse,
  RepoDetailResponse,
  RepoSummary,
} from "../../api/contract";
import { ApiError } from "../api";
import { evidenceLink } from "../evidence";
import { STATE_WORDS, plural, timeAgo } from "../format";
import { linkHandler, navigate, paths } from "../router";
import { POLL_MS, queryKeys, repoNeedsUpdate, repoQuery } from "../queries";
import { startTask } from "../tasks";
import { StateMark } from "./state-mark";
import { QueryStatus } from "./query-status";

interface RepoPanelProps {
  owner: string;
  name: string;
  overview: OverviewResponse;
  onRefresh: (repo?: string) => void;
  refreshing: boolean;
}

type Entry = RepoDetailResponse["practices"][number];

interface CheckProps {
  check: CheckResult;
}

interface PracticeEntryProps {
  entry: Entry;
  repo: RepoSummary;
}

interface Section {
  state: "fail" | "unknown" | "pass" | "not_applicable" | "pending";
  open: boolean;
  entries: Entry[];
}

function close() {
  navigate(paths.overview);
}

/** Behind and couldn't-check are expanded; following and doesn't-apply fold away. */
function sectionsFor(detail: RepoDetailResponse): Section[] {
  const valid = detail.practices.filter((entry) => entry.practice.valid);
  const checked = valid.filter((entry) => entry.result.checkedAt !== null);

  const sections: Section[] = [
    {
      state: "pending",
      open: true,
      entries: valid.filter((entry) => entry.result.checkedAt === null),
    },
    {
      state: "fail",
      open: true,
      entries: checked.filter((entry) => entry.result.state === "fail"),
    },
    {
      state: "unknown",
      open: true,
      entries: checked.filter((entry) => entry.result.state === "unknown"),
    },
    { state: "pass", open: false, entries: valid.filter((entry) => entry.result.state === "pass") },
    {
      state: "not_applicable",
      open: false,
      entries: valid.filter((entry) => entry.result.state === "not_applicable"),
    },
  ];

  return sections.filter((section) => section.entries.length > 0);
}

const NOT_SET = new Set([null, "false"]);

/** One plain sentence per failing or unknown check, phrased for its type. */
function outcome(check: CheckResult): string | null {
  if (check.state === "unknown") {
    return check.detail ?? "Shipshape couldn't read what this check needs.";
  }

  if (check.state !== "fail") {
    return null;
  }

  const where = check.path ?? "The file";

  switch (check.type) {
    case "file-exists":
      return check.expected === "false" ? `${where} should not exist.` : `${where} is missing.`;
    case "file-matches":
      return check.actual === null
        ? `${where} is missing.`
        : `${where} differs from the catalog copy.`;
    case "file-contains":
      return check.actual === null
        ? `${where} is missing.`
        : `${where} doesn't contain the expected text.`;
    case "json-path":
    case "yaml-path":
      if (check.actual === null) {
        return (
          check.detail ?? (NOT_SET.has(check.expected) ? "Present but shouldn't be." : "Not set.")
        );
      }

      break;
    default:
      break;
  }

  if (check.expected !== null && check.actual !== null) {
    return `Expected ${check.expected}, found ${check.actual}.`;
  }

  return check.detail ?? "This check didn't pass.";
}

function FileComparison({ check }: CheckProps) {
  if (check.type !== "file-matches" || check.state !== "fail" || check.actual === null) {
    return null;
  }

  return (
    <details className="compare">
      <summary>Compare with the catalog copy</summary>
      <div className="compare-panes">
        <figure>
          <figcaption>Catalog</figcaption>
          <pre>{check.expected}</pre>
        </figure>
        <figure>
          <figcaption>This repository</figcaption>
          <pre>{check.actual}</pre>
        </figure>
      </div>
    </details>
  );
}

function PracticeEntry({ entry, repo }: PracticeEntryProps) {
  const { practice, result, checks } = entry;
  const href = paths.practice(practice.id);

  return (
    <li className={`entry entry-${result.state}`}>
      <div className="entry-head">
        <StateMark state={result.checkedAt ? result.state : "pending"} loading={result.retrying} />
        <a href={href} onClick={linkHandler(href)} className="entry-title">
          {practice.title}
        </a>
      </div>
      {result.retrying && (
        <p className="loading" role="status">
          Retrying unavailable checks…
        </p>
      )}
      <p className="entry-evidence">
        {result.checkedAt
          ? `Checked ${timeAgo(result.checkedAt)}`
          : "Not checked against the current catalog yet"}
        {practice.kind === "files" && entry.headSha && ` · commit ${entry.headSha.slice(0, 7)}`}
        {practice.kind === "settings" && result.checkedAt && " · live settings at check time"}
      </p>
      {result.state === "not_applicable" && (
        <p className="entry-evidence">Outside this practice’s repository applicability rules.</p>
      )}
      {checks.length > 0 && (
        <ul className="checks">
          {checks.map((check) => (
            <li key={check.label} className={`check check-${check.state}`}>
              <span className="check-label">{check.label}</span>
              <span className="check-outcome">
                {check.state === "pass" ? (check.detail ?? "Check passed.") : outcome(check)}
              </span>
              {evidenceLink(repo, entry.headSha, check) && (
                <a
                  href={evidenceLink(repo, entry.headSha, check) ?? undefined}
                  target="_blank"
                  rel="noreferrer"
                >
                  View source at checked commit
                </a>
              )}
              <FileComparison check={check} />
            </li>
          ))}
        </ul>
      )}
      {result.state === "fail" && (
        <a className="button button-small" href={href} onClick={linkHandler(href)}>
          View practice and fix instructions
        </a>
      )}
    </li>
  );
}

interface RepositoryChecksProps {
  detail: RepoDetailResponse;
}

function RepositoryChecks({ detail }: RepositoryChecksProps) {
  const sections = sectionsFor(detail);
  const retrying = detail.practices.filter((entry) => entry.result.retrying).length;
  const neverChecked = detail.practices.every((entry) => entry.result.checkedAt === null);

  return (
    <>
      {retrying > 0 && (
        <p className="loading" role="status">
          Retrying {plural(retrying, "unavailable practice")}. Results will appear automatically.
        </p>
      )}
      {neverChecked && (
        <p className="notice">
          Shipshape hasn't checked this repository yet. Use Check again to queue it now.
        </p>
      )}

      {sections.map((section) => (
        <section key={section.state} className="panel-section">
          {section.open ? (
            <>
              <h3>
                {STATE_WORDS[section.state]}{" "}
                <span className="section-count">{section.entries.length}</span>
              </h3>
              <ul className="entries">
                {section.entries.map((entry) => (
                  <PracticeEntry key={entry.practice.id} entry={entry} repo={detail.repo} />
                ))}
              </ul>
            </>
          ) : (
            <details>
              <summary>
                {STATE_WORDS[section.state]}{" "}
                <span className="section-count">{section.entries.length}</span>
              </summary>
              <ul className="entries">
                {section.entries.map((entry) => (
                  <PracticeEntry key={entry.practice.id} entry={entry} repo={detail.repo} />
                ))}
              </ul>
            </details>
          )}
        </section>
      ))}

      {sections.some((section) => section.state === "fail") && (
        <p id="fix-note" className="panel-foot">
          Fix instructions come from your current catalog. These checks are read-only; changes are
          made through a separately reviewed pull request.
        </p>
      )}
    </>
  );
}

function useRepositoryDetail(owner: string, name: string, overview: OverviewResponse) {
  const client = useQueryClient();

  const query = useQuery({
    ...repoQuery(owner, name),
    refetchInterval: ({ state }) =>
      state.status !== "error" && (!state.data || repoNeedsUpdate(state.data, overview))
        ? POLL_MS
        : false,
  });

  async function reload() {
    const response = await query.refetch();

    if (!response.isSuccess) {
      return;
    }

    const latest = response.data;
    client.setQueryData<OverviewResponse>(queryKeys.overview, (current) => {
      if (!current || current.catalog.sha !== latest.catalog.sha) {
        return current;
      }

      return {
        ...current,
        repos: current.repos.map((item) =>
          item.fullName === latest.repo.fullName ? latest.repo : item,
        ),
        results: {
          ...current.results,
          [latest.repo.fullName]: Object.fromEntries(
            latest.practices.map((entry) => [entry.practice.id, entry.result]),
          ),
        },
      };
    });
  }

  return { query, reload };
}

export function RepoPanel({ owner, name, overview, onRefresh, refreshing }: RepoPanelProps) {
  const fullName = `${owner}/${name}`;
  const summary = overview.repos.find((item) => item.fullName === fullName);
  const { query, reload } = useRepositoryDetail(owner, name, overview);
  const detail = query.data ?? null;

  const error = query.error
    ? query.error instanceof ApiError
      ? query.error.message
      : "The repository couldn't be loaded."
    : null;

  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close();
      }
    };

    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  }, [fullName]);

  const repo = detail?.repo ?? summary;

  const checkedAt =
    detail?.practices.find((entry) => entry.result.checkedAt)?.result.checkedAt ?? null;

  return (
    <>
      <button
        type="button"
        className="scrim"
        aria-label="Close repository panel"
        tabIndex={-1}
        onClick={close}
      />
      <aside className="panel" aria-labelledby="panel-title">
        <header className="panel-head">
          <div>
            <p className="panel-owner">{owner}</p>
            <h2 id="panel-title" ref={heading} tabIndex={-1}>
              {name}
            </h2>
          </div>
          <button type="button" className="button button-quiet" onClick={close}>
            Close
          </button>
        </header>

        {repo && (
          <dl className="facts">
            <div>
              <dt>Visibility</dt>
              <dd>{repo.private ? "Private" : "Public"}</dd>
            </div>
            <div>
              <dt>Language</dt>
              <dd>{repo.language ?? "None detected"}</dd>
            </div>
            <div>
              <dt>Branch</dt>
              <dd>{repo.defaultBranch}</dd>
            </div>
            <div>
              <dt>Checked</dt>
              <dd>{timeAgo(checkedAt)}</dd>
            </div>
          </dl>
        )}

        <div className="panel-actions">
          {repo && (
            <a className="button button-quiet" href={repo.url} target="_blank" rel="noreferrer">
              Open on GitHub
            </a>
          )}
          <button
            type="button"
            className="button button-quiet"
            disabled={query.isFetching}
            onClick={() => startTask(reload())}
            title="Load the latest stored results for this repository"
          >
            {query.isFetching ? "Refreshing…" : "Refresh"}
          </button>
          <button
            type="button"
            className="button button-quiet"
            disabled={refreshing}
            onClick={() => onRefresh(fullName)}
          >
            {refreshing ? "Checking…" : "Check again"}
          </button>
        </div>

        {error && (
          <p className="notice notice-error" role="alert">
            {error}{" "}
            <button
              type="button"
              className="link-button"
              onClick={() => startTask(query.refetch())}
            >
              Try again
            </button>
          </p>
        )}
        <QueryStatus
          query={query}
          label={detail ? "Updating checks…" : "Loading checks…"}
          background={detail !== null}
        />
        {detail && <RepositoryChecks detail={detail} />}
      </aside>
    </>
  );
}
