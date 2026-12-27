import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type SubmitEvent } from "react";
import type {
  ApiErrorResponse,
  CatalogWriteResponse,
  OverviewResponse,
  PracticeDetailResponse,
  PracticeOrigin,
  PracticeSummary,
  SavePracticeRequest,
} from "../../api/contract";
import { ApiError } from "../api";
import { Distribution } from "../components/distribution";
import { exceptionNote } from "../components/exception-form";
import { StateMark } from "../components/state-mark";
import { QueryStatus } from "../components/query-status";
import { STATE_WORDS } from "../format";
import { cellState, practiceCounts } from "../model";
import {
  deletePracticeMutationOptions,
  resetPracticeMutationOptions,
  savePracticeMutationOptions,
} from "../mutations";
import { originNote } from "../origin";
import { RESERVED_PRACTICE_ID } from "../../dashboard-routes";
import { linkHandler, navigate, paths } from "../router";
import { practiceQuery } from "../queries";
import { yamlId } from "../yaml-id";
import { startTask } from "../tasks";
import { PracticeFiles, type Draft } from "./practice-files";

const TEMPLATE = `version: 1
id: my-practice
title: My practice
summary: One line that says what this practice keeps true.
kind: files
appliesTo:
  languages: [TypeScript, JavaScript]
checks:
  - type: file-exists
    path: README.md
`;

function draftFrom(detail: PracticeDetailResponse | null): Draft {
  return {
    yaml: detail?.yaml ?? TEMPLATE,
    instructions: detail?.instructions ?? "",
    files: detail?.files.map((file) => ({ ...file })) ?? [],
  };
}

type Issues = NonNullable<ApiErrorResponse["issues"]>;

type SaveResult =
  | ({ ok: true } & CatalogWriteResponse)
  | { ok: false; error: string; issues: Issues };

interface EditorProps {
  overview: OverviewResponse;
  id: string | null;
}

interface FormProps extends EditorProps {
  detail: PracticeDetailResponse | null;
}

export function PracticeEditor({ overview, id }: EditorProps) {
  const query = useQuery(practiceQuery(id));

  if (id !== null && query.isPending) {
    return <QueryStatus query={query} label="Loading practice…" />;
  }

  if (id !== null && query.isError && !query.data) {
    return (
      <section className="empty-state">
        <h1>
          {query.error instanceof ApiError
            ? query.error.message
            : "The practice couldn't be loaded."}
        </h1>
        <p>
          <button type="button" className="link-button" onClick={() => startTask(query.refetch())}>
            Try again
          </button>
        </p>
        <p>
          <a href={paths.practices} onClick={linkHandler(paths.practices)}>
            Back to practices
          </a>
        </p>
      </section>
    );
  }

  return <PracticeForm key={id ?? "new"} overview={overview} id={id} detail={query.data ?? null} />;
}

interface PracticeAttentionProps extends EditorProps {
  id: string;
}

function PracticeAttention({ overview, id }: PracticeAttentionProps) {
  const accepted = overview.repos.flatMap((repo) => {
    const cell = overview.results[repo.fullName]?.[id];

    return cell?.state === "accepted" && cell.exception
      ? [{ repo, exception: cell.exception }]
      : [];
  });

  const attention = overview.repos
    .map((repo) => ({ repo, state: cellState(overview, repo.fullName, id) }))
    .filter((item) => item.state === "fail" || item.state === "unknown")
    .toSorted((a, b) =>
      a.state === b.state
        ? a.repo.fullName.localeCompare(b.repo.fullName)
        : a.state === "fail"
          ? -1
          : 1,
    );

  return (
    <aside className="attention" aria-labelledby="attention-title">
      <h2 id="attention-title">Needs attention</h2>
      {attention.length === 0 ? (
        <p className="hint">
          {accepted.length > 0
            ? "Nothing left to fix. Accepted failures are listed below."
            : "Every repository this practice applies to follows it."}
        </p>
      ) : (
        <ul>
          {attention.map(({ repo, state }) => {
            const href = paths.repo(repo.fullName);

            return (
              <li key={repo.fullName}>
                <StateMark state={state} label={STATE_WORDS[state]} />
                <a href={href} onClick={linkHandler(href)}>
                  <span className="attention-owner">{repo.owner}/</span>
                  {repo.name}
                </a>
              </li>
            );
          })}
        </ul>
      )}
      {accepted.length > 0 && (
        <>
          <h2>Accepted</h2>
          <ul>
            {accepted.map(({ repo, exception }) => {
              const href = paths.repo(repo.fullName);

              return (
                <li key={repo.fullName}>
                  <StateMark state="accepted" />
                  <div>
                    <a href={href} onClick={linkHandler(href)}>
                      <span className="attention-owner">{repo.owner}/</span>
                      {repo.name}
                    </a>
                    <p className="exception-reason">{exception.reason}</p>
                    <p className="hint">{exceptionNote(exception)}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </aside>
  );
}

interface SaveFeedbackProps {
  result: SaveResult | null;
  repository: string;
}

function SaveFeedback({ result, repository }: SaveFeedbackProps) {
  const feedback = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (result) {
      feedback.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [result]);

  return (
    <>
      <div ref={feedback} />
      {result && !result.ok && (
        <div className="notice notice-error" role="alert">
          <p>{result.error}</p>
          {result.issues.length > 0 && (
            <ul className="issues">
              {result.issues.map((issue) => (
                <li key={`${issue.path}:${issue.message}`}>
                  <code>{issue.path || "practice.yml"}</code> {issue.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {result?.ok && (
        <p className="notice notice-ok" role="status">
          Saved to {repository} as commit <code>{result.catalogSha.slice(0, 7)}</code>.{" "}
          {result.reloadPending
            ? "Reload pending. Refresh this page later to see the change."
            : "Repositories are being checked again."}
        </p>
      )}
    </>
  );
}

interface PracticeHeaderProps {
  id: string | null;
  summary: PracticeSummary | null;
  repository: string;
}

function PracticeHeader({ id, summary, repository }: PracticeHeaderProps) {
  return (
    <>
      <nav className="crumbs" aria-label="Breadcrumb">
        <a href={paths.practices} onClick={linkHandler(paths.practices)}>
          Practices
        </a>
      </nav>
      <header className="page-head">
        <div>
          <h1>{id === null ? "New practice" : (summary?.title ?? id)}</h1>
          <p className="page-lead">
            {id === null
              ? "Describe what every matching repository should have. Shipshape checks it everywhere once you save."
              : summary?.valid === false
                ? `This practice is invalid, so it is not checked: ${summary.error ?? "unknown error"}`
                : summary?.summary}
          </p>
          {summary && id !== null && (
            <p className="origin-note">{originNote(summary, repository)}</p>
          )}
        </div>
      </header>
    </>
  );
}

type CatalogAction = "reset" | "remove";

interface CatalogActionsProps {
  id: string;
  origin?: PracticeOrigin;
  saving: boolean;
  confirming: CatalogAction | null;
  onSelect: (action: CatalogAction | null) => void;
  onReset: () => void;
  onRemove: () => void;
}

function CatalogActions({
  id,
  origin,
  saving,
  confirming,
  onSelect,
  onReset,
  onRemove,
}: CatalogActionsProps) {
  const builtIn = origin === "built-in" || origin === "override";
  const removalLabel = builtIn ? "Turn off" : "Delete practice";

  if (confirming) {
    const resetting = confirming === "reset";

    return (
      <span
        className="confirm"
        role="group"
        aria-label={resetting ? "Confirm reset" : "Confirm removal"}
      >
        {resetting
          ? "Discard your edits and use the built-in version?"
          : builtIn
            ? `Turn off ${id}? You can turn it back on from Practices.`
            : `Delete ${id} from the catalog?`}
        <button
          type="button"
          className="button button-danger button-small"
          disabled={saving}
          onClick={resetting ? onReset : onRemove}
        >
          {resetting ? "Reset to built-in" : removalLabel}
        </button>
        <button
          type="button"
          className="button button-quiet button-small"
          onClick={() => onSelect(null)}
        >
          Keep it
        </button>
      </span>
    );
  }

  return (
    <span className="secondary-actions push-end">
      {origin === "override" && (
        <button type="button" className="button button-quiet" onClick={() => onSelect("reset")}>
          Reset to built-in
        </button>
      )}
      <button type="button" className="button button-quiet" onClick={() => onSelect("remove")}>
        {removalLabel}
      </button>
    </span>
  );
}

function PracticeForm({ overview, id, detail }: FormProps) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<Draft>(() => draftFrom(detail));
  const [result, setResult] = useState<SaveResult | null>(null);
  const [confirming, setConfirming] = useState<CatalogAction | null>(null);

  const saveMutation = useMutation(savePracticeMutationOptions(client));
  const deleteMutation = useMutation(deletePracticeMutationOptions(client));
  const resetMutation = useMutation(resetPracticeMutationOptions(client));

  const saving = saveMutation.isPending || deleteMutation.isPending || resetMutation.isPending;

  const pending = Boolean(result?.ok && result.reloadPending);
  const original = draftFrom(detail);
  const dirty = JSON.stringify(draft) !== JSON.stringify(original) || id === null;
  const summary = overview.practices.find((item) => item.id === id) ?? detail?.practice ?? null;

  function showError(fallback: string) {
    return (cause: Error) =>
      setResult({
        ok: false,
        error: cause instanceof ApiError ? cause.message : fallback,
        issues: cause instanceof ApiError ? cause.issues : [],
      });
  }

  function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();

    if (pending) {
      return;
    }

    const target = id ?? yamlId(draft.yaml);

    if (!target) {
      setResult({
        ok: false,
        error: "Add an id to practice.yml before saving.",
        issues: [
          { path: "id", message: "Use lowercase words joined by hyphens, like husky-lint-staged." },
        ],
      });

      return;
    }

    if (target === RESERVED_PRACTICE_ID) {
      setResult({
        ok: false,
        error: "This id is reserved.",
        issues: [
          { path: "id", message: `"${target}" is the new-practice page. Choose another id.` },
        ],
      });

      return;
    }

    if (id === null && overview.practices.some((practice) => practice.id === target)) {
      setResult({
        ok: false,
        error: `A practice with the id ${target} already exists.`,
        issues: [
          {
            path: "id",
            message:
              "Saving would replace its definition, instructions and files. Open it to edit, or choose another id.",
          },
        ],
      });

      return;
    }

    setResult(null);

    const body: SavePracticeRequest = {
      yaml: draft.yaml,
      instructions: draft.instructions.trim() ? draft.instructions : null,
      files: draft.files,
    };

    if (id === null) {
      body.createOnly = true;
    }

    saveMutation.mutate(
      { id: target, body },
      {
        onSuccess: (saved, variables) => {
          setResult({ ok: true, ...saved });

          if (id === null && !saved.reloadPending) {
            navigate(paths.practice(variables.id), { replace: true });
          }
        },
        onError: showError("The practice couldn't be saved."),
      },
    );
  }

  function remove() {
    if (!id) {
      return;
    }

    deleteMutation.mutate(id, {
      onSuccess: (saved) => {
        if (saved.reloadPending) {
          setResult({ ok: true, ...saved });
        } else {
          navigate(paths.practices, { replace: true });
        }
      },
      onError: showError("The practice couldn't be removed."),
    });
  }

  function reset() {
    if (!id) {
      return;
    }

    resetMutation.mutate(id, {
      onSuccess: (saved) => {
        if (saved.reloadPending) {
          setResult({ ok: true, ...saved });

          return;
        }

        setDraft(draftFrom(client.getQueryData(practiceQuery(id).queryKey) ?? null));
        setConfirming(null);
        setResult(null);
      },
      onError: showError("The practice couldn't be reset."),
    });
  }

  const counts = id ? practiceCounts(overview, id) : null;

  return (
    <>
      <PracticeHeader id={id} summary={summary} repository={overview.catalog.repo} />

      {counts && <Distribution counts={counts} />}

      <div className="editor-layout">
        <form className="editor" onSubmit={save}>
          <PracticeFiles draft={draft} setDraft={setDraft} />
          <SaveFeedback result={result} repository={overview.catalog.repo} />

          <div className="editor-actions">
            <button
              type="submit"
              className="button button-primary"
              disabled={saving || pending || !dirty}
            >
              {saving ? "Saving…" : id === null ? "Add practice" : "Save practice"}
            </button>
            {id !== null && (
              <button
                type="button"
                className="button button-quiet"
                disabled={saving || pending || !dirty}
                onClick={() => setDraft(original)}
              >
                Discard changes
              </button>
            )}
            {id !== null && (
              <CatalogActions
                id={id}
                origin={summary?.origin}
                saving={saving || pending}
                confirming={confirming}
                onSelect={setConfirming}
                onReset={reset}
                onRemove={remove}
              />
            )}
          </div>
        </form>

        {id !== null && <PracticeAttention overview={overview} id={id} />}
      </div>
    </>
  );
}
