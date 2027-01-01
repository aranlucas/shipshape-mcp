import { z } from "zod";
import { firstNonPassing, type CheckOutcome } from "./checks/result";
import { finitePreparation, packageScriptTarget } from "./package-script";
import { workspaceMembers, type WorkspaceMember } from "./workspace";
import { readConfigFile } from "./repository-files";
import { isPackageManifestPath } from "./repository-paths";
import type { RepoSnapshot } from "./snapshot";

const Manifest = z.object({
  // Preserve non-string script names for shadowing checks without following them.
  scripts: z.object({ test: z.string().trim().min(1) }).catchall(z.string().catch("")),
});

const DIRECT_VITEST =
  /^(?:vitest|pnpm(?:[ \t]+exec)?[ \t]+vitest|npx(?:[ \t]+--no-install)?[ \t]+vitest|npm[ \t]+exec[ \t]+(?:--[ \t]+)?vitest|yarn(?:[ \t]+exec)?[ \t]+vitest|bunx[ \t]+vitest|bun[ \t]+x[ \t]+vitest)((?:[ \t]+[\w./=,:+@%-]+)*)$/u;

// Bun's native runner can load a checked-in environment fixture before Vitest.
const BUN_VITEST =
  /^bun(?:[ \t]+--env-file=[\w./-]+)*[ \t]+run[ \t]+--bun[ \t]+vitest((?:[ \t]+[\w./=,:+@%-]+)*)$/u;

const INFORMATION_ONLY = /(?:^|\s)(?:--help|--version|-h|-v)(?:=|\s|$)|^\s*(?:list|init)(?:\s|$)/u;

type Scripts = Readonly<Record<string, string>>;

function directVitest(script: string, scripts: Scripts): string | undefined {
  if (
    Object.hasOwn(scripts, "vitest") &&
    (/^(?:pnpm|yarn) vitest(?: |$)/u.test(script) || BUN_VITEST.test(script))
  ) {
    return undefined;
  }

  return (DIRECT_VITEST.exec(script) ?? BUN_VITEST.exec(script))?.[1];
}

// A recursive or filtered call is evidence only when each selected member
// actually declares the named script and it ends in a real Vitest command.
function runsInWorkspace(command: string, members: WorkspaceMember[] | undefined): boolean {
  const match = /^pnpm (?:-r|--recursive|--filter ([\w@./-]+)) (?:run )?(test(?::[\w.-]+)*)$/u.exec(
    command,
  );

  if (!match || !members) {
    return false;
  }

  const [, filter, name] = match;
  const selected = filter ? members.filter((member) => member.name === filter) : members;

  return (
    selected.length > 0 &&
    selected.every(({ scripts }) => {
      const target = packageScriptTarget("test", scripts, { name });
      const args = target ? directVitest(target, scripts) : undefined;

      return args !== undefined && !INFORMATION_ONLY.test(args);
    })
  );
}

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

  const { scripts } = manifest.data;

  const members =
    path === "package.json" && snapshot.tree?.paths.has("pnpm-workspace.yaml")
      ? workspaceMembers(snapshot, "pnpm")
      : undefined;

  const script = packageScriptTarget("test", scripts, {
    workspaceBuild: () =>
      members?.every((member) =>
        Boolean(member.scripts.build && finitePreparation(member.scripts.build)),
      ) === true,
    setup: (step) => {
      const args = directVitest(step, scripts);

      return args !== undefined
        ? /^ run(?: |$)/u.test(args) &&
            !INFORMATION_ONLY.test(args) &&
            !/(?:^| )(-w|--watch)(?:[ =]|$)/u.test(args)
        : runsInWorkspace(step, members);
    },
  });

  if (!script) {
    return {
      state: "unknown",
      path,
      detail: "Review the test script chain or shadowed Vitest executable.",
    };
  }

  const args = directVitest(script, scripts);

  if (args !== undefined) {
    return INFORMATION_ONLY.test(args)
      ? { state: "fail", path, detail: "scripts.test only requests Vitest information or setup." }
      : { state: "pass", path, detail: "scripts.test runs Vitest." };
  }

  if (runsInWorkspace(script, members)) {
    return { state: "pass", path, detail: "The selected workspace test scripts run Vitest." };
  }

  // Other shell flow and unsupported runners still need review.
  const needsReview =
    scripts.test.includes("&&") ||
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
