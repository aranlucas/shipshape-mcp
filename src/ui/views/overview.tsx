import { useQuery } from "@tanstack/react-query";
import { QueryStatus } from "../components/query-status";
import { prioritiesQuery } from "../queries";
import { useMemo, useState } from "react";
import type { ExceptionFinding, OverviewResponse, PracticeSummary } from "../../api/contract";
import { exceptionNote } from "../components/exception-form";
import { Legend } from "../components/legend";
import { PracticeRail } from "../components/practice-rail";
import { RepoList } from "../components/repo-list";
import { RepoPanel } from "../components/repo-panel";
import { plural } from "../format";
import {
  compareTallies,
  needsAttention,
  practiceGroups,
  summarize,
  tallyRepo,
  type PortfolioSummary,
} from "../model";
import { linkHandler, paths } from "../router";

interface OverviewProps {
  overview: OverviewResponse;
  login: string;
  repo: { owner: string; name: string } | null;
  onRefresh: (repo?: string) => void;
  refreshing: boolean;
}

interface OverviewStatusProps {
  summary: PortfolioSummary;
  practices: PracticeSummary[];
}

function OverviewStatus({ summary, practices }: OverviewStatusProps) {
  const invalid = practices.filter((practice) => !practice.valid);

  return (
    <>
      <section className="status" aria-labelledby="status-line">
        <h1 id="status-line" className="status-line">
          {summary.clear} of {summary.applicable} repositories follow every practice that applies.
        </h1>
        <p className="status-detail">
          {summary.behindRepos > 0 &&
            `${plural(summary.behindRepos, "repository is", "repositories are")} behind. `}
          {summary.acceptedRepos > 0 &&
            `${plural(summary.acceptedRepos, "repository has", "repositories have")} only accepted failures left. `}
          {summary.unknownRepos > 0 &&
            `${plural(summary.unknownRepos, "repository has", "repositories have")} checks Shipshape couldn't run. `}
          {summary.unchecked > 0 &&
            `${plural(summary.unchecked, "repository hasn't", "repositories haven't")} been fully checked against the current catalog yet.`}
        </p>
      </section>

      {invalid.length > 0 && (
        <p className="notice notice-error">
          {invalid.length === 1 ? "One practice isn't" : `${invalid.length} practices aren't`} being
          checked because {invalid.length === 1 ? "its definition is" : "their definitions are"}{" "}
          invalid:{" "}
          {invalid.map((practice, index) => (
            <span key={practice.id}>
              {index > 0 && ", "}
              <a
                href={paths.practice(practice.id)}
                onClick={linkHandler(paths.practice(practice.id))}
              >
                {practice.id}
              </a>
            </span>
          ))}
          .
        </p>
      )}
    </>
  );
}

interface ExceptionListProps {
  label: string;
  findings: ExceptionFinding[];
}

function ExceptionList({ label, findings }: ExceptionListProps) {
  const pairs = findings.flatMap(({ practice, repos }) =>
    repos.map((repo) => ({ practice, repo })),
  );

  if (pairs.length === 0) {
    return null;
  }

  return (
    <details>
      <summary>
        {label} <span>{pairs.length}</span>
      </summary>
      <ul className="exception-list">
        {pairs.map(({ practice, repo }) => (
          <li key={`${repo.fullName}:${practice.id}`}>
            <p>
              <a href={paths.repo(repo.fullName)} onClick={linkHandler(paths.repo(repo.fullName))}>
                {repo.fullName}
              </a>{" "}
              {practice.title}
            </p>
            <p className="exception-reason">{repo.exception.reason}</p>
            <p className="hint">{exceptionNote(repo.exception)}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}

function FixNext({ overview }: Pick<OverviewProps, "overview">) {
  const query = useQuery(prioritiesQuery(overview));
  const [expanded, setExpanded] = useState(false);
  const actions = query.data?.actions;
  const preview = 3;

  return (
    <>
      <section id="fix-next" aria-labelledby="fix-next-title">
        <h2 id="fix-next-title">Fix next</h2>
        <QueryStatus query={query} label="Loading priorities…" background={Boolean(actions)} />
        {query.isError && <p role="alert">{query.error.message}</p>}
        {actions?.length === 0 && <p>No recorded failures in active repositories.</p>}
        {actions && actions.length > 0 && (
          <ol>
            {(expanded ? actions : actions.slice(0, preview)).map(({ practice, repos }) => (
              <li key={practice.id}>
                <a
                  href={paths.practice(practice.id)}
                  onClick={linkHandler(paths.practice(practice.id))}
                >
                  {practice.title}
                </a>{" "}
                <span>{plural(repos.length, "repository", "repositories")} behind</span>
                {repos.some((repo) => repo.exception) && (
                  <span>
                    {plural(
                      repos.filter((repo) => repo.exception).length,
                      "exception no longer applies",
                      "exceptions no longer apply",
                    )}
                  </span>
                )}
              </li>
            ))}
          </ol>
        )}
        {actions && actions.length > preview && (
          <button
            type="button"
            className="link-button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Show fewer" : `Show all ${actions.length} fixes`}
          </button>
        )}
      </section>
      {query.data && (query.data.notNeeded.length > 0 || query.data.accepted.length > 0) && (
        <section id="exceptions" aria-label="Accepted exceptions">
          <ExceptionList label="Exceptions no longer needed" findings={query.data.notNeeded} />
          <ExceptionList label="Accepted failures" findings={query.data.accepted} />
        </section>
      )}
    </>
  );
}

interface PracticeFocusProps {
  practice: PracticeSummary;
  count: number;
  onClear: () => void;
}

function PracticeFocus({ practice, count, onClear }: PracticeFocusProps) {
  return (
    <div className="focus-bar" role="status">
      <p>
        <strong>{practice.title}</strong>
        <span>
          {count === 0
            ? "Every repository follows this practice, is exempt or has an accepted failure."
            : `${plural(count, "repository needs", "repositories need")} attention.`}
        </span>
      </p>
      <a href={paths.practice(practice.id)} onClick={linkHandler(paths.practice(practice.id))}>
        Open practice
      </a>
      <button type="button" className="link-button" onClick={onClear}>
        Show all repositories
      </button>
    </div>
  );
}

export function Overview({ overview, login, repo, onRefresh, refreshing }: OverviewProps) {
  const [owner, setOwner] = useState("");
  const [query, setQuery] = useState("");
  const [behindOnly, setBehindOnly] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  const [focused, setFocused] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);

  const tallies = useMemo(
    () => overview.repos.map((item) => tallyRepo(overview, item)),
    [overview],
  );

  const active = tallies.filter((tally) => !tally.repo.fork && !tally.repo.archived);
  const summary = summarize(active);

  const owners = [...new Set(overview.repos.map((item) => item.owner))].toSorted((a, b) =>
    a === login ? -1 : b === login ? 1 : a.localeCompare(b),
  );

  if (owner && !owners.includes(owner)) {
    setOwner("");
  }

  const needle = query.trim().toLowerCase();
  const columns = practiceGroups(overview.practices);
  const practices = columns.flatMap((group) => group.practices);
  const focus = practices.find((practice) => practice.id === focused) ?? null;

  const visible = (showInactive ? tallies : active)
    .filter((tally) => !owner || tally.repo.owner === owner)
    .filter((tally) => !needle || tally.repo.name.toLowerCase().includes(needle))
    .filter((tally) => !behindOnly || tally.behind > 0)
    .filter((tally) => !focus || needsAttention(overview, tally.repo.fullName, focus.id));

  const groups = owners.flatMap((name) => {
    const ownerTallies = visible
      .filter((tally) => tally.repo.owner === name)
      .toSorted(compareTallies);

    return ownerTallies.length > 0 ? [{ owner: name, tallies: ownerTallies }] : [];
  });

  const requested = repo ? `${repo.owner}/${repo.name}`.toLowerCase() : null;

  const selected = requested
    ? overview.repos.find((item) => item.fullName.toLowerCase() === requested)
    : null;

  const hidden = tallies.length - active.length;

  if (overview.repos.length === 0) {
    return (
      <section className="empty-state">
        <h1>No repositories yet</h1>
        <p>
          Use Find my repositories to load repositories from your GitHub App installations and run
          their first checks.
        </p>
        <p>
          <a href="https://github.com/aranlucas/shipshape-mcp/blob/main/docs/setup.md">
            Read the setup guide
          </a>
        </p>
      </section>
    );
  }

  if (overview.practices.length === 0) {
    return (
      <section className="empty-state">
        <h1>Your catalog is empty</h1>
        <p>Practices you add are checked against every repository.</p>
        <p>
          <a
            className="button button-primary"
            href={paths.newPractice}
            onClick={linkHandler(paths.newPractice)}
          >
            Add a practice
          </a>
        </p>
      </section>
    );
  }

  return (
    <>
      <OverviewStatus summary={summary} practices={overview.practices} />
      <FixNext overview={overview} />

      {repo && !selected && <p role="status">Repository not found.</p>}

      <div className="board">
        <PracticeRail
          overview={overview}
          groups={columns}
          focused={focus?.id ?? null}
          onFocus={setFocused}
          onHover={setHovered}
        />

        <section className="board-repos" aria-label="Repositories">
          <div className="toolbar" role="group" aria-label="Filter repositories">
            <label className="field field-search">
              <span className="sr-only">Find a repository</span>
              <input
                type="search"
                placeholder="Find a repository"
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
            </label>
            <label className="field">
              <span className="sr-only">Owner</span>
              <select value={owner} onChange={(event) => setOwner(event.currentTarget.value)}>
                <option value="">All owners</option>
                {owners.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="toggle">
              <input
                type="checkbox"
                checked={behindOnly}
                onChange={(event) => setBehindOnly(event.currentTarget.checked)}
              />
              Behind only
            </label>
            {hidden > 0 && (
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={showInactive}
                  onChange={(event) => setShowInactive(event.currentTarget.checked)}
                />
                Show{" "}
                {plural(hidden, "fork or archived repository", "forks and archived repositories")}
              </label>
            )}
          </div>

          {focus && (
            <PracticeFocus
              practice={focus}
              count={
                active.filter((tally) => needsAttention(overview, tally.repo.fullName, focus.id))
                  .length
              }
              onClear={() => setFocused(null)}
            />
          )}

          <Legend />

          {groups.length > 0 ? (
            <RepoList
              overview={overview}
              practices={practices}
              groups={groups}
              selected={selected?.fullName ?? null}
              highlight={hovered ?? focus?.id ?? null}
            />
          ) : (
            !focus && (
              <p className="no-match">
                No repositories match these filters.{" "}
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    setOwner("");
                    setQuery("");
                    setBehindOnly(false);
                  }}
                >
                  Clear filters
                </button>
              </p>
            )
          )}
        </section>
      </div>

      {selected && (
        <RepoPanel
          summary={selected}
          overview={overview}
          onRefresh={onRefresh}
          refreshing={refreshing}
        />
      )}
    </>
  );
}
