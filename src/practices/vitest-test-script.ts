import { z } from "zod";
import { firstNonPassing, type CheckOutcome } from "./checks/result";
import { readConfigFile } from "./repository-files";
import { isPackageManifestPath } from "./repository-paths";
import type { RepoSnapshot } from "./snapshot";

const Manifest = z.object({ scripts: z.object({ test: z.string().trim().min(1) }) });

const DIRECT_VITEST =
  /^(?:vitest|pnpm(?:\s+exec)?\s+vitest|npx(?:\s+--no-install)?\s+vitest|npm\s+exec\s+(?:--\s+)?vitest|yarn(?:\s+exec)?\s+vitest|bunx\s+vitest|bun\s+x\s+vitest)((?:\s+[\w./=,:+@%-]+)*)$/u;

const INFORMATION_ONLY = /(?:^|\s)(?:--help|--version|-h|-v)(?:=|\s|$)|^\s*(?:list|init)(?:\s|$)/u;

function inspectManifest(snapshot: RepoSnapshot, path: string): CheckOutcome {
  const file = readConfigFile(snapshot, path, "json");

  if (file.status !== "available") {
    return {
      state: "unknown",
      path,
      detail: file.status === "unavailable" ? file.detail : `${path} could not be read.`,
    };
  }

  const manifest = Manifest.safeParse(file.value);

  if (!manifest.success) {
    return { state: "fail", path, detail: "Declare a non-empty scripts.test that runs Vitest." };
  }

  const script = manifest.data.scripts.test;
  const invocation = DIRECT_VITEST.exec(script);

  if (invocation) {
    return INFORMATION_ONLY.test(invocation[1] ?? "")
      ? { state: "fail", path, detail: "scripts.test only requests Vitest information or setup." }
      : { state: "pass", path, detail: "scripts.test directly runs Vitest." };
  }

  // Shell flow, wrappers and script aliases need review without executing repository code.
  const needsReview =
    /[&|;\n\r`$<>\\'"(){}]|^\w+=|^(?:npm|pnpm|yarn|bun|node|sh|bash|env|cross-env)\b/u.test(script);

  return {
    state: needsReview ? "unknown" : "fail",
    path,
    detail: needsReview
      ? "scripts.test needs review: a direct Vitest invocation could not be proven."
      : "scripts.test must run Vitest, for example: vitest run.",
  };
}

export function inspectVitestTestScripts(snapshot: RepoSnapshot): CheckOutcome {
  if (!snapshot.tree) {
    return {
      state: "unknown",
      path: null,
      detail: snapshot.treeError ?? "The repository tree could not be read.",
    };
  }

  const paths = [...snapshot.tree.paths].filter(isPackageManifestPath).toSorted();

  const inspections = paths.map((path) => inspectManifest(snapshot, path));
  const nonPassing = firstNonPassing(inspections);

  if (nonPassing) {
    return nonPassing;
  }

  return snapshot.tree.truncated
    ? { state: "unknown", path: null, detail: "The repository tree was truncated." }
    : {
        state: "pass",
        path: null,
        detail: paths.length
          ? `All ${paths.length} tracked package.json files have a test script that runs Vitest.`
          : "No tracked package.json files found.",
      };
}
