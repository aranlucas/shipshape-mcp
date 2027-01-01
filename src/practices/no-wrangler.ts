import { z } from "zod";
import {
  isConfigObject,
  isConfigObjectMap,
  type ConfigDocument,
  type ConfigValue,
} from "./config-value";
import { firstNonPassing, type CheckOutcome } from "./checks/result";
import { readConfigFile } from "./repository-files";
import { calledWorkflow } from "./reusable-workflow";
import { isActionManifestPath, isPackageManifestPath, isWorkflowPath } from "./repository-paths";
import { hidesCommandSubstitution, invokesShellCommand } from "./shell-command";
import type { RepoSnapshot } from "./snapshot";

const DEPENDENCY_SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

const Text = z.string();

const Reference = Text.optional();

const Scripts = z.record(Text, Text);

// A bounded command recognizer: quoted prose is not an executable invocation.
const WRANGLER_COMMAND =
  /^\s*(?:(?:env|command|exec|if|then|do|sudo|cross-env|corepack)\s+|[A-Za-z_]\w*=\S+\s+)*(?:(?:(?:pnpm|yarn)\s+(?:exec|dlx)\s+|bun\s+x\s+|bunx\s+|npx\s+(?:(?:--yes|-y|--no-install)\s+)?|npm\s+exec\s+(?:--\s+)?))?(?:(?:\.\/)?node_modules\/\.bin\/)?(?:wrangler(?:@[^\s'"]+)?|"wrangler"|'wrangler')(?=\s|$)/u;

const WRANGLER_ALIAS = /^\s*(?:pnpm|yarn|bun|bunx|npx|npm)\s+.*\bwrangler(?:@[^\s]+)?(?=\s|$)/u;

const INDIRECT_SHELL = /^\s*(?:(?:exec|env)\s+)*(?:(?:sh|bash|zsh)\s+-[\w]*c|eval\s|\$)/u;

function inspectCommand(script: string): CheckOutcome {
  const source = script.replaceAll(/\\\r?\n/gu, "");
  // A single-quoted delimiter sends the literal program to Node. Backticks
  // inside that body are JavaScript templates, not shell commands.
  const nodeProgram = /^node(?: --input-type=module)? <<'(\w+)'\r?\n([\s\S]*)$/u.exec(source);

  if (nodeProgram) {
    const lines = nodeProgram[2].replace(/\r?\n$/u, "").split(/\r?\n/u);

    if (
      lines.indexOf(nodeProgram[1]) === lines.length - 1 &&
      !/\bwrangler\b/iu.test(nodeProgram[2])
    ) {
      return { state: "pass" };
    }
  }

  if (invokesShellCommand(source, WRANGLER_COMMAND)) {
    return {
      state: "fail",
      detail: "Replace this explicit Wrangler CLI invocation with the supported cf command.",
    };
  }

  // The command splitter sees parentheses in a regex or arithmetic test as
  // command boundaries. Normalize only literal tests without executable text.
  const commands = source
    .replaceAll(
      /^(?:[ \t]*)if \[\[ !? ?"\$\w+" =~ \^[\w()[\]\\.+*|?-]+\$ \]\]; then/gmu,
      "if true; then",
    )
    .replaceAll(/^[ \t]*if \(\( (?:\$\{#?\w+\}|[\w \t<>=!&|+*-])+ \)\); then/gmu, "if true; then")
    .replaceAll(/^[ \t]*\w+=\$\(\((?:\$\(date \+%s\)|[\w ()+*/%-])+\)\)$/gmu, "");

  if (
    invokesShellCommand(source, WRANGLER_ALIAS) ||
    invokesShellCommand(commands, INDIRECT_SHELL) ||
    hidesCommandSubstitution(source)
  ) {
    return {
      state: "unknown",
      detail: "Review the package alias or indirect shell command for Wrangler usage.",
    };
  }

  return { state: "pass" };
}

function summarize(outcomes: CheckOutcome[]): CheckOutcome {
  return firstNonPassing(outcomes) ?? { state: "pass" };
}

function inspectManifest(manifest: ConfigDocument): CheckOutcome {
  // Check names before validating versions so a known banned declaration still fails.
  const declarations = DEPENDENCY_SECTIONS.map((section) => manifest[section]);

  const banned = declarations.some(
    (section) =>
      isConfigObject(section) &&
      Object.entries(section).some(
        ([name, version]) =>
          name === "wrangler" || /^npm:wrangler(?:@|$)/u.test(Text.safeParse(version).data ?? ""),
      ),
  );

  if (banned) {
    return {
      state: "fail",
      detail: "Remove the direct Wrangler dependency. cf is not required by this check.",
    };
  }

  const invalid = declarations.some(
    (section) => section !== undefined && !Scripts.safeParse(section).success,
  );

  const scripts = manifest.scripts === undefined ? {} : manifest.scripts;
  const hasScripts = isConfigObject(scripts);

  const commands = hasScripts
    ? Object.entries(scripts).map(([name, source]) => {
        const text = Text.safeParse(source);

        const outcome: CheckOutcome = text.success
          ? inspectCommand(text.data)
          : { state: "unknown", detail: "Package script must be a string." };

        return { ...outcome, detail: outcome.detail ? `scripts.${name}: ${outcome.detail}` : null };
      })
    : [];

  return summarize([
    ...commands,
    ...(invalid || !hasScripts
      ? [
          {
            state: "unknown" as const,
            detail: "Package scripts or dependency sections could not be read.",
          },
        ]
      : []),
  ]);
}

function inspectSteps(value: ConfigValue | undefined): CheckOutcome[] {
  if (!Array.isArray(value) || !value.every(isConfigObject)) {
    return [{ state: "unknown", detail: "Workflow or composite action steps could not be read." }];
  }

  return value.flatMap((step) => {
    const outcomes: CheckOutcome[] = [];
    const use = Reference.safeParse(step.uses).data;

    if (use && /^cloudflare\/wrangler-action(?:\/[^@]+)?@/iu.test(use)) {
      outcomes.push({
        state: "fail",
        actual: use,
        detail: "Replace cloudflare/wrangler-action with a cf-based workflow.",
      });
    }

    if (step.run !== undefined) {
      const run = Text.safeParse(step.run);

      outcomes.push(
        run.success
          ? inspectCommand(run.data)
          : { state: "unknown", detail: "A run command is not a string." },
      );
    }

    if (step.parallel !== undefined) {
      outcomes.push(...inspectSteps(step.parallel));
    }

    return outcomes;
  });
}

function inspectWorkflow(
  config: ConfigDocument,
  snapshot: RepoSnapshot,
  path: string,
): CheckOutcome {
  if (!isWorkflowPath(path)) {
    const runs = config.runs;

    if (!isConfigObject(runs)) {
      return { state: "unknown", detail: "Action execution configuration could not be read." };
    }

    return runs.using === "composite" ? summarize(inspectSteps(runs.steps)) : { state: "pass" };
  }

  const jobs = config.jobs;

  if (!isConfigObjectMap(jobs)) {
    return { state: "unknown", detail: "Workflow jobs could not be read." };
  }

  return summarize(
    Object.values(jobs).flatMap((job): CheckOutcome[] => {
      if (job.uses === undefined) {
        return inspectSteps(job.steps);
      }

      const reference = Reference.safeParse(job.uses).data;
      const target = reference?.startsWith("./") ? reference.slice(2) : "";

      // The repository-wide scan checks this exact file at the same commit,
      // including its own calls. Never follow links or recurse through jobs.
      if (
        job.steps === undefined &&
        isWorkflowPath(target) &&
        target !== path &&
        snapshot.tree?.paths.has(target)
      ) {
        return [];
      }

      if (job.steps === undefined && reference && !target) {
        const called = calledWorkflow(snapshot, path, reference);

        if (called && isConfigObjectMap(called.jobs)) {
          return Object.values(called.jobs).flatMap((item) => inspectSteps(item.steps));
        }
      }

      return [
        {
          state: "unknown",
          detail: "Reusable workflow usage requires review for Wrangler.",
        },
        ...(job.steps === undefined ? [] : inspectSteps(job.steps)),
      ];
    }),
  );
}

function relevantPath(path: string): boolean {
  return isPackageManifestPath(path) || isWorkflowPath(path) || isActionManifestPath(path);
}

function inspectFile(snapshot: RepoSnapshot, path: string): CheckOutcome {
  const file = readConfigFile(snapshot, path, isPackageManifestPath(path) ? "json" : "yaml");

  if (file.status !== "available") {
    return {
      state: "unknown",
      path,
      detail: file.status === "unavailable" ? file.detail : "Tracked file could not be read.",
    };
  }

  if (!isConfigObject(file.value)) {
    return { state: "unknown", path, detail: "Expected a configuration object." };
  }

  const outcome = isPackageManifestPath(path)
    ? inspectManifest(file.value)
    : inspectWorkflow(file.value, snapshot, path);

  return { ...outcome, path };
}

export function inspectNoWrangler(snapshot: RepoSnapshot): CheckOutcome {
  if (!snapshot.tree) {
    return {
      state: "unknown",
      detail: snapshot.treeError ?? "Repository inventory is unavailable.",
    };
  }

  const outcomes = [...snapshot.tree.paths]
    .filter(relevantPath)
    .toSorted()
    .map((path) => inspectFile(snapshot, path));

  if (snapshot.tree.truncated) {
    outcomes.push({ state: "unknown", detail: "Repository inventory was truncated." });
  }

  const result = summarize(outcomes);

  return result.state === "pass"
    ? {
        state: "pass",
        detail:
          "No direct Wrangler dependencies or explicit CLI usage found in tracked manifests, workflows, and composite actions. cf is not required.",
      }
    : result;
}
