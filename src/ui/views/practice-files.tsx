import { useRef, useState, type Dispatch, type KeyboardEvent, type SetStateAction } from "react";

export interface Draft {
  yaml: string;
  instructions: string;
  files: Array<{ path: string; content: string }>;
}

type Tab = { kind: "yaml" } | { kind: "instructions" } | { kind: "file"; index: number };

interface PracticeFilesProps {
  draft: Draft;
  setDraft: Dispatch<SetStateAction<Draft>>;
}

export function PracticeFiles({ draft, setDraft }: PracticeFilesProps) {
  const [tab, setTab] = useState<Tab>({ kind: "yaml" });
  const [newPath, setNewPath] = useState("");
  const releaseTab = useRef(false);

  const tabValue =
    tab.kind === "yaml"
      ? draft.yaml
      : tab.kind === "instructions"
        ? draft.instructions
        : (draft.files[tab.index]?.content ?? "");

  const tabName =
    tab.kind === "yaml"
      ? "practice.yml"
      : tab.kind === "instructions"
        ? "instructions.md"
        : `files/${draft.files[tab.index]?.path ?? ""}`;

  function handleEditorKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    const leaveEditor = releaseTab.current;
    releaseTab.current = event.key === "Escape";

    if (event.key !== "Tab" || event.shiftKey || leaveEditor) {
      return;
    }

    const area = event.currentTarget;

    event.preventDefault();
    area.setRangeText("  ", area.selectionStart, area.selectionEnd, "end");
    updateTab(area.value);
  }

  function updateTab(value: string) {
    setDraft((previous) => {
      if (tab.kind === "yaml") {
        return { ...previous, yaml: value };
      }

      if (tab.kind === "instructions") {
        return { ...previous, instructions: value };
      }

      return {
        ...previous,
        files: previous.files.map((file, index) =>
          index === tab.index ? { ...file, content: value } : file,
        ),
      };
    });
  }

  return (
    <>
      <div className="tabs" role="tablist" aria-label="Practice files">
        <button
          type="button"
          role="tab"
          aria-selected={tab.kind === "yaml"}
          onClick={() => setTab({ kind: "yaml" })}
        >
          practice.yml
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab.kind === "instructions"}
          onClick={() => setTab({ kind: "instructions" })}
        >
          instructions.md
        </button>
        {draft.files.map((file, index) => (
          <button
            key={file.path}
            type="button"
            role="tab"
            aria-selected={tab.kind === "file" && tab.index === index}
            onClick={() => setTab({ kind: "file", index })}
          >
            {file.path}
          </button>
        ))}
      </div>

      <label className="code-field">
        <span className="sr-only">{tabName}</span>
        <textarea
          className="code"
          spellCheck={false}
          autoComplete="off"
          rows={Math.max(16, tabValue.split("\n").length + 2)}
          value={tabValue}
          placeholder={
            tab.kind === "instructions"
              ? "Guidance for the agent that fixes this practice, such as what to adapt per repository."
              : undefined
          }
          onChange={(event) => updateTab(event.currentTarget.value)}
          aria-describedby="editor-keyboard-hint"
          onKeyDown={handleEditorKey}
          onBlur={() => {
            releaseTab.current = false;
          }}
        />
      </label>

      <p className="hint" id="editor-keyboard-hint">
        Tab indents. Press Escape, then Tab to leave the editor.
      </p>

      <div className="file-tools">
        {tab.kind === "file" ? (
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setDraft((previous) => ({
                ...previous,
                files: previous.files.filter((_, index) => index !== tab.index),
              }));
              setTab({ kind: "yaml" });
            }}
          >
            Remove {tabName}
          </button>
        ) : (
          <span className="hint">
            Canonical files are compared by <code>file-matches</code> checks, as{" "}
            <code>source: files/…</code>.
          </span>
        )}
        <span className="add-file">
          <label>
            <span className="sr-only">New file path</span>
            <input
              type="text"
              placeholder=".github/dependabot.yml"
              value={newPath}
              onChange={(event) => setNewPath(event.currentTarget.value)}
            />
          </label>
          <button
            type="button"
            className="button button-small"
            disabled={!newPath.trim() || draft.files.some((file) => file.path === newPath.trim())}
            onClick={() => {
              const path = newPath.trim().replace(/^\/+/u, "");
              setDraft((previous) => ({
                ...previous,
                files: [...previous.files, { path, content: "" }],
              }));
              setTab({ kind: "file", index: draft.files.length });
              setNewPath("");
            }}
          >
            Add file
          </button>
        </span>
      </div>
    </>
  );
}
