import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { OverviewResponse } from "../api/contract";
import { ApiError } from "./api";
import { QueryStatus } from "./components/query-status";
import { plural, timeAgo } from "./format";
import { refreshMutationOptions } from "./mutations";
import { overviewQuery } from "./queries";
import { linkHandler, paths, useRoute, type Route } from "./router";
import { startTask } from "./tasks";
import { Overview } from "./views/overview";
import { PracticeEditor } from "./views/practice-editor";
import { Practices } from "./views/practices";

const TITLES = {
  overview: "Repositories",
  practices: "Practices",
  practice: "Practice",
  "new-practice": "New practice",
  missing: "Not found",
} satisfies Record<Route["view"], string>;

interface MastheadProps {
  login: string;
  overview: OverviewResponse | null;
  onRefresh: () => void;
  refreshing: boolean;
  section: "repositories" | "practices";
}

interface AppProps {
  login: string;
}

function Masthead({ login, overview, onRefresh, refreshing, section }: MastheadProps) {
  const pending = overview?.sweep.pending ?? 0;

  return (
    <header className="masthead">
      <a className="wordmark" href={paths.overview} onClick={linkHandler(paths.overview)}>
        Shipshape
      </a>
      <nav className="primary-nav" aria-label="Sections">
        <a
          href={paths.overview}
          onClick={linkHandler(paths.overview)}
          aria-current={section === "repositories" ? "page" : undefined}
        >
          Repositories
        </a>
        <a
          href={paths.practices}
          onClick={linkHandler(paths.practices)}
          aria-current={section === "practices" ? "page" : undefined}
        >
          Practices
        </a>
      </nav>
      <div className="sweep">
        <span role="status">
          {overview &&
            (pending > 0 ? (
              <span className="sweep-running">
                Checking… {plural(pending, "evaluation")} remaining
              </span>
            ) : (
              <span>
                {overview.sweep.lastCompletedAt
                  ? `Checked ${timeAgo(overview.sweep.lastCompletedAt)}`
                  : "Not checked yet"}
              </span>
            ))}
        </span>
        <button
          type="button"
          className="button button-quiet button-small"
          disabled={refreshing || pending > 0 || !overview}
          onClick={onRefresh}
        >
          {overview?.repos.length === 0 ? "Find my repositories" : "Check all again"}
        </button>
      </div>
      <div className="account">
        <span>@{login}</span>
        <form method="post" action="/app/logout">
          <button type="submit" className="link-button">
            Sign out
          </button>
        </form>
      </div>
    </header>
  );
}

interface PageProps {
  route: Route;
  overview: OverviewResponse | null;
  login: string;
  onRefresh: (repo?: string) => void;
  refreshing: boolean;
}

function Page({ route, overview, login, onRefresh, refreshing }: PageProps) {
  if (route.view === "missing") {
    return (
      <section className="empty-state">
        <h1>There's nothing at this address</h1>
        <p>
          <a href={paths.overview} onClick={linkHandler(paths.overview)}>
            Go to your repositories
          </a>
        </p>
      </section>
    );
  }

  if (!overview) {
    return null;
  }

  switch (route.view) {
    case "overview":
      return (
        <Overview
          overview={overview}
          login={login}
          repo={route.repo}
          onRefresh={onRefresh}
          refreshing={refreshing}
        />
      );
    case "practices":
      return <Practices overview={overview} />;
    case "practice":
      return <PracticeEditor overview={overview} id={route.id} />;
    case "new-practice":
      return <PracticeEditor overview={overview} id={null} />;
  }
}

export function App({ login }: AppProps) {
  const route = useRoute();
  const client = useQueryClient();
  const query = useQuery(overviewQuery);
  const overview = query.data ?? null;

  const refreshMutation = useMutation(refreshMutationOptions(client));

  const cause = refreshMutation.error ?? query.error;

  const error = cause
    ? cause instanceof ApiError
      ? cause.message
      : refreshMutation.error
        ? "Shipshape couldn't queue the check."
        : "Shipshape couldn't load your repositories."
    : null;

  useEffect(() => {
    document.title = `${TITLES[route.view]} | Shipshape`;
  }, [route.view]);

  const section =
    route.view === "overview" || route.view === "missing" ? "repositories" : "practices";

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Masthead
        login={login}
        overview={overview}
        onRefresh={() => refreshMutation.mutate()}
        refreshing={refreshMutation.isPending}
        section={section}
      />
      <main id="main" className={`page page-${route.view}`}>
        {error && (
          <p className="notice notice-error" role="alert">
            {error}{" "}
            <button
              type="button"
              className="link-button"
              onClick={() => {
                refreshMutation.reset();
                startTask(query.refetch());
              }}
            >
              Try again
            </button>
          </p>
        )}
        <QueryStatus
          query={query}
          background={overview !== null}
          label={overview ? "Updating repositories…" : "Loading repositories…"}
        />
        <Page
          route={route}
          overview={overview}
          login={login}
          onRefresh={refreshMutation.mutate}
          refreshing={refreshMutation.isPending}
        />
      </main>
    </>
  );
}
