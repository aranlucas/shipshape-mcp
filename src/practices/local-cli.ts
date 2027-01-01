import type { CheckOutcome } from "./checks/result";
import { developmentTarget, devScript, unwrapDev, type DevelopmentTarget } from "./dev-command";
import { developmentPackages } from "./dev-workspace";
import { joinPath } from "./lint-config";
import { readConfigFile, unreadableOutcome } from "./repository-files";
import type { Check } from "./schema";
import type { RepoSnapshot } from "./snapshot";
import { PackageScripts, type WorkspaceMember } from "./workspace";

type LocalCliCheck = Extract<Check, { type: "portless-dev" }>;

const OUTCOMES: Record<DevelopmentTarget, CheckOutcome> = {
  unknown: {
    state: "unknown",
    detail: "Review the default development commands. Some targets could not be verified.",
  },
  missing: { state: "fail", detail: "Install portless as a local devDependency." },
  unwrapped: { state: "fail", detail: "Wrap the default web dev command with portless run." },
  portless: {
    state: "pass",
    detail: "Each selected web command uses portless run with a local devDependency.",
  },
  nonserver: {
    state: "pass",
    detail: "The development process declares portless.proxy=false and has no default web command.",
  },
};

function combined(targets: DevelopmentTarget[]): DevelopmentTarget {
  return (
    targets.find((target) => target === "missing" || target === "unwrapped") ??
    (targets.includes("unknown")
      ? "unknown"
      : targets.includes("portless")
        ? "portless"
        : (targets[0] ?? "unknown"))
  );
}

function nonServer(member: WorkspaceMember, command: string, snapshot: RepoSnapshot): boolean {
  const { tree } = snapshot;
  const path = (file: string) => joinPath(member.directory, file);

  if (
    member.portless?.proxy !== false ||
    !tree ||
    tree.truncated ||
    tree.paths.has(path("portless.json")) ||
    tree.paths.has(path(".config/portless.json"))
  ) {
    return false;
  }

  // Treat the native declaration as evidence only for checked-in process
  // entry points. Known web CLIs are classified before reaching this branch.
  const entry =
    /^\.\/(scripts\/[\w-]+\.sh)$/u.exec(command)?.[1] ??
    (member.dependencies["@modelcontextprotocol/server"] &&
      /^tsx (src\/[\w/-]+\.ts)$/u.exec(command)?.[1]);

  return Boolean(entry && tree.paths.has(path(entry)));
}

function concurrent(
  command: string,
  member: WorkspaceMember,
  installed: boolean,
): DevelopmentTarget {
  const start = /^concurrently (?:--kill-others )?/u.exec(command)?.[0];

  if (!start) {
    return "unknown";
  }

  const commands = command.slice(start.length).split('" "', 9);

  if (
    commands.length < 2 ||
    commands.length > 8 ||
    !commands[0].startsWith('"') ||
    !commands.at(-1)?.endsWith('"')
  ) {
    return "unknown";
  }

  const targets: DevelopmentTarget[] = [];

  for (const [index, task] of commands.entries()) {
    const part = task.slice(index === 0 ? 1 : 0, index === commands.length - 1 ? -1 : undefined);

    if (!/^[\w@./:= -]+$/u.test(part)) {
      return "unknown";
    }

    const alias = /^pnpm (?:run )?([\w:.-]+)$/u.exec(part)?.[1];
    const child = alias ? devScript(member, alias) : unwrapDev(part);

    if (child && /^vite build(?: --config [\w./-]+)? --watch$/u.test(child)) {
      continue;
    }

    targets.push(developmentTarget(child ?? "", member, installed));
  }

  return combined(targets);
}

function inspectPortless(root: WorkspaceMember, snapshot: RepoSnapshot): CheckOutcome {
  if (!Object.hasOwn(root.scripts, "dev")) {
    return { state: "pass", detail: "No scripts.dev declared; no default web server to check." };
  }

  let budget = 64;

  function inspect(member: WorkspaceMember, name: string, depth = 0): DevelopmentTarget {
    if (depth > 4 || --budget < 0) {
      return "unknown";
    }

    const command = devScript(member, name);

    if (!command || command.length > 4096) {
      return "unknown";
    }

    const installed = Boolean(
      (member.devDependencies.portless ?? root.devDependencies.portless)?.trim(),
    );

    const target = developmentTarget(command, member, installed);

    if (target !== "unknown") {
      return target;
    }

    if (command === "expo-agent-cli start" && name === "dev" && member.scripts.web) {
      return inspect(member, "web", depth + 1);
    }

    if (nonServer(member, command, snapshot)) {
      return "nonserver";
    }

    const group = /^pnpm run "\/\^dev:\(([\w|-]+)\)\$\/"$/u.exec(command)?.[1];

    if (group) {
      const labels = group.split("|");

      if (labels.length < 2 || labels.length > 8 || labels.includes("")) {
        return "unknown";
      }

      return combined(labels.map((label) => inspect(member, "dev:" + label, depth + 1)));
    }

    if (member.directory === ".") {
      const selected = developmentPackages(command, snapshot);

      if (selected) {
        return combined(selected.map((child) => inspect(child, "dev", depth + 1)));
      }
    }

    return concurrent(command, member, installed);
  }

  const result = inspect(root, "dev");

  if (result === "nonserver") {
    // The default might be a stdio process with a separate web API.
    const alternatives = Object.keys(root.scripts).filter(
      (key) => key === "web" || key.startsWith("dev:"),
    );

    return OUTCOMES[combined([result, ...alternatives.map((name) => inspect(root, name))])];
  }

  return OUTCOMES[result];
}

export function inspectLocalCli(check: LocalCliCheck, snapshot: RepoSnapshot): CheckOutcome {
  const path = joinPath(check.directory, "package.json");
  const file = readConfigFile(snapshot, path, "json");

  if (file.status !== "available") {
    return unreadableOutcome(file, path, "The package manifest is missing.");
  }

  const manifest = PackageScripts.safeParse(file.value);

  if (!manifest.success) {
    return { state: "unknown", path, detail: "Package scripts or dependencies could not be read." };
  }

  const outcome = inspectPortless({ ...manifest.data, directory: check.directory }, snapshot);

  return { ...outcome, path };
}
