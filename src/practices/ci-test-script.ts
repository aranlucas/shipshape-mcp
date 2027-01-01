import { z } from "zod";
import { CI_WORKFLOW_PATH } from "./ci-required-checks";
import {
  configObject,
  isConfigObject,
  isConfigObjectMap,
  type ConfigDocument,
  type ConfigValue,
} from "./config-value";
import { readConfigFile, unreadableOutcome } from "./repository-files";
import type { CheckOutcome } from "./checks/result";
import type { RepoSnapshot } from "./snapshot";

const Manifest = z.object({ scripts: z.record(z.string(), z.string()).default({}) });

const RunCommand = z.string().optional();

type Invocation = "invoked" | "absent" | "unknown";

/** Resolve simple package-script aliases without evaluating repository code. */
function invokesTest(
  source: string,
  scripts: Readonly<Record<string, string>>,
  visited: string[] = [],
): Invocation {
  const lines = source
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));

  if (!lines.length) {
    return "absent";
  }

  if (lines.length > 1) {
    return "unknown";
  }

  // Literal variables in front of a command do not change which script it runs.
  const command = (lines[0] ?? "")
    .replaceAll(/\s+/gu, " ")
    .replace(/^(?:[A-Za-z_]\w*=[\w./:=-]* )+/u, "");

  const call = /^(pnpm|npm|yarn|bun) (run )?([\w:.-]+)$/u.exec(command);
  const name = call?.[3];

  if (!name) {
    if (!/^[\w ./:=-]+$/u.test(command) || /^(?:pnpm|npm|yarn|bun)\b/u.test(command)) {
      return "unknown";
    }

    // A wrapper such as xvfb-run or corepack may run the script, unlike a command that prints it.
    const wrapped = /^(?!(?:echo|printf) ).* ((?:pnpm|npm|yarn|bun) .+)$/u.exec(command)?.[1];

    return wrapped && invokesTest(wrapped, scripts, visited) !== "absent" ? "unknown" : "absent";
  }

  if (name === "test") {
    // `bun test` starts Bun's own runner and ignores scripts.test; only `bun run test` runs it.
    const bunBuiltin = call?.[1] === "bun" && !call[2];

    return bunBuiltin && scripts.test?.trim().replaceAll(/\s+/gu, " ") !== "bun test"
      ? "absent"
      : "invoked";
  }

  if (!Object.hasOwn(scripts, name)) {
    return "absent";
  }

  if (visited.includes(name) || visited.length >= 8) {
    return "unknown";
  }

  return invokesTest(scripts[name], scripts, [...visited, name]);
}

function rootDirectory(value: ConfigValue | undefined): boolean {
  return value === undefined || value === "." || value === "./";
}

function stepInvocations(
  value: ConfigValue | undefined,
  scripts: Readonly<Record<string, string>>,
  uncertain: boolean,
  inheritedDirectory: ConfigValue | undefined,
): Invocation[] {
  if (!Array.isArray(value) || !value.every(isConfigObject)) {
    return ["unknown"];
  }

  return value.flatMap((step) => {
    const guarded = uncertain || Object.hasOwn(step, "if") || Boolean(step["continue-on-error"]);

    if (Object.hasOwn(step, "parallel")) {
      return stepInvocations(step.parallel, scripts, guarded, inheritedDirectory);
    }

    const run = RunCommand.safeParse(step.run).data;

    if (run === undefined) {
      // Action names are not evidence that the package script is invoked.
      return ["absent"];
    }

    const invocation = invokesTest(run, scripts);
    const directory = step["working-directory"] ?? inheritedDirectory;

    return [
      invocation === "invoked" && (guarded || !rootDirectory(directory)) ? "unknown" : invocation,
    ];
  });
}

function defaultDirectory(config: ConfigDocument): ConfigValue | undefined {
  return configObject(configObject(config.defaults).run)["working-directory"];
}

export function inspectCiTestScript(snapshot: RepoSnapshot): CheckOutcome {
  const manifestFile = readConfigFile(snapshot, "package.json", "json");

  if (manifestFile.status !== "available") {
    return unreadableOutcome(manifestFile, "package.json", "Declare a package test script.");
  }

  const manifest = Manifest.safeParse(manifestFile.value);

  if (!manifest.success) {
    return { state: "unknown", path: "package.json", detail: "Package scripts could not be read." };
  }

  if (!manifest.data.scripts.test?.trim()) {
    return {
      state: "fail",
      path: "package.json",
      detail: "Declare a non-empty scripts.test and run it in ci.yml.",
    };
  }

  const file = readConfigFile(snapshot, CI_WORKFLOW_PATH, "yaml");
  const evidence = { path: CI_WORKFLOW_PATH };

  if (file.status !== "available") {
    return unreadableOutcome(file, CI_WORKFLOW_PATH, "The required CI workflow is missing.");
  }

  const workflow = file.value;

  if (!isConfigObject(workflow) || !isConfigObjectMap(workflow.jobs)) {
    return { ...evidence, state: "unknown", detail: "CI jobs could not be read." };
  }

  const directory = defaultDirectory(workflow);

  const invocations = new Set(
    Object.values(workflow.jobs).flatMap((job) =>
      stepInvocations(
        job.steps,
        manifest.data.scripts,
        Object.hasOwn(job, "if") ||
          Boolean(job["continue-on-error"]) ||
          Object.hasOwn(job, "strategy"),
        defaultDirectory(job) ?? directory,
      ),
    ),
  );

  if (invocations.has("invoked")) {
    return {
      ...evidence,
      state: "pass",
      detail: "ci.yml invokes the declared package test script.",
    };
  }

  return invocations.has("unknown")
    ? {
        ...evidence,
        state: "unknown",
        detail:
          "A test-script invocation could not be proven. Review indirect commands, conditions, directories, or reusable workflows.",
      }
    : {
        ...evidence,
        state: "fail",
        detail: "Run the package test script in ci.yml, for example: pnpm test.",
      };
}
