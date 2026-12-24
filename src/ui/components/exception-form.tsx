import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type SubmitEvent } from "react";
import type { AcceptedException } from "../../api/contract";
import { ApiError } from "../api";
import { calendarDay, today } from "../format";
import { removeExceptionMutationOptions, saveExceptionMutationOptions } from "../mutations";

const REASON_LIMIT = 500;

/** What an exception means for its result now, in one sentence. */
export function exceptionNote(exception: AcceptedException): string {
  switch (exception.status) {
    case "active":
      return exception.until
        ? `Accepted through ${calendarDay(exception.until)} (UTC), then it counts again.`
        : "Accepted with no end date.";
    case "not_needed":
      return "The exception is no longer needed.";
    case "expired":
      return `The exception ended after ${calendarDay(exception.until ?? "")}, so this counts again.`;
    case "practice_changed":
      return "The practice’s checks changed after this was accepted, so this counts again.";
    case "new_failures":
      return `This counts again because something else fails now: ${(exception.newFailures ?? []).join("; ")}.`;
    case "unverified":
      return "The exception waits until Shipshape can check this again.";
  }
}

interface PairProps {
  repo: string;
  practiceId: string;
  /** Names the practice in button labels, which repeat once per practice. */
  title: string;
}

function errorText(error: Error, fallback: string): string {
  if (!(error instanceof ApiError)) {
    return fallback;
  }

  return error.issues[0]?.message ?? error.message;
}

export function RemoveException({ repo, practiceId, title }: PairProps) {
  const client = useQueryClient();
  const removal = useMutation(removeExceptionMutationOptions(client));

  return (
    <>
      <button
        type="button"
        className="button button-quiet button-small"
        aria-label={`Remove the exception for ${title}`}
        disabled={removal.isPending}
        onClick={() => removal.mutate({ repo, practiceId })}
      >
        {removal.isPending ? "Removing…" : "Remove exception"}
      </button>
      {removal.error && (
        <span className="form-error" role="alert">
          {errorText(removal.error, "The exception couldn't be removed.")}
        </span>
      )}
    </>
  );
}

interface ExceptionFormProps extends PairProps {
  checkedAt: string;
  exception?: AcceptedException;
  onClose: () => void;
}

function ExceptionForm({
  repo,
  practiceId,
  title,
  checkedAt,
  exception,
  onClose,
}: ExceptionFormProps) {
  const client = useQueryClient();
  const save = useMutation(saveExceptionMutationOptions(client));
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [reason, setReason] = useState(exception?.reason ?? "");

  // A passed date can't be saved again, so accepting an expired failure starts without one.
  const [until, setUntil] = useState(
    exception?.until && exception.until >= today() ? exception.until : "",
  );

  useEffect(() => field.current?.focus(), []);

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    save.mutate(
      { repo, practiceId, body: { reason: reason.trim(), until: until || null, checkedAt } },
      { onSuccess: onClose },
    );
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      // Escape also closes the panel, which would discard the reason.
      event.stopPropagation();
      onClose();
    }
  }

  return (
    <form
      className="exception-form"
      aria-label={`Accept ${title}`}
      onSubmit={submit}
      onKeyDown={onKeyDown}
    >
      <label htmlFor={`${id}-reason`}>Why is this failure acceptable here?</label>
      <textarea
        id={`${id}-reason`}
        ref={field}
        rows={3}
        required
        maxLength={REASON_LIMIT}
        value={reason}
        onChange={(event) => setReason(event.currentTarget.value)}
      />
      <label htmlFor={`${id}-until`}>Accept through (optional)</label>
      <input
        id={`${id}-until`}
        type="date"
        min={today()}
        value={until}
        aria-describedby={`${id}-hint`}
        onChange={(event) => setUntil(event.currentTarget.value)}
      />
      <p id={`${id}-hint`} className="hint">
        It counts again after this day (UTC), if the practice’s checks change, or if another of its
        checks starts failing.
      </p>
      {save.error && (
        <p className="form-error" role="alert">
          {errorText(save.error, "The exception couldn't be saved.")}
        </p>
      )}
      <div className="exception-actions">
        <button
          type="submit"
          className="button button-primary button-small"
          disabled={save.isPending || !reason.trim()}
        >
          {save.isPending ? "Saving…" : "Accept failure"}
        </button>
        <button type="button" className="button button-quiet button-small" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

interface ExceptionControlsProps extends PairProps {
  /** Check time of a current failure; null when there is none to accept. */
  failedAt: string | null;
  exception?: AcceptedException;
}

/** The reason a failure was accepted, and the controls to accept, edit or remove it. */
export function ExceptionControls({ failedAt, exception, ...pair }: ExceptionControlsProps) {
  const [editing, setEditing] = useState(false);
  const active = exception?.status === "active";

  return (
    <div className="exception">
      {exception && (
        <>
          <p className="exception-reason">{exception.reason}</p>
          <p className="entry-evidence">{exceptionNote(exception)}</p>
        </>
      )}
      {editing && failedAt !== null ? (
        <ExceptionForm
          {...pair}
          checkedAt={failedAt}
          exception={exception}
          onClose={() => setEditing(false)}
        />
      ) : (
        <div className="exception-actions">
          {failedAt !== null && (
            <button
              type="button"
              className="button button-quiet button-small"
              aria-label={
                active ? `Edit the exception for ${pair.title}` : `Accept ${pair.title} failing`
              }
              onClick={() => setEditing(true)}
            >
              {active ? "Edit exception" : exception ? "Accept again" : "Accept this failure"}
            </button>
          )}
          {exception && <RemoveException {...pair} />}
        </div>
      )}
    </div>
  );
}
