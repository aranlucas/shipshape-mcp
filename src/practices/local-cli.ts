import { z } from "zod";
import type { CheckOutcome } from "./checks/result";
import { joinPath } from "./lint-config";
import { readConfigFile, unreadableOutcome } from "./repository-files";
import type { Check } from "./schema";
import type { RepoSnapshot } from "./snapshot";

const Manifest = z.object({
  scripts: z.record(z.string(), z.string()).default({}),
  dependencies: z.record(z.string(), z.string()).default({}),
  devDependencies: z.record(z.string(), z.string()).default({}),
});

type PackageManifest = z.infer<typeof Manifest>;

type LocalCliCheck = Extract<Check, { type: "portless-dev" }>;

type Invocation = "portless" | "web" | "unknown";

// Varlock only injects environment variables, so `varlock run --inject vars -- <command>` runs
// <command> unchanged.
const ENV_WRAPPER =
  /^(?:(?:pnpm|yarn) exec |npm exec -- |bun x )?varlock run (?:--?[\w-]+(?: [\w.:=-]+)? )*?-- /u;

const LOCAL_RUNNER = /^(?:(?:pnpm|yarn) exec |npm exec -- |bun x )/u;

/** Resolve only simple aliases and commands; repository scripts are never executed. */
function devInvocation(
  source: string,
  scripts: Readonly<Record<string, string>>,
  visited: string[] = [],
): Invocation {
  const command = source
    .trim()
    .replaceAll(/[ \t]+/gu, " ")
    .replace(/^exec /u, "")
    .replace(ENV_WRAPPER, "");

  if (!command || !/^[\w@./:= -]+$/u.test(command)) {
    return "unknown";
  }

  const alias = /^(?:npm run |(?:pnpm|yarn|bun) (?:run )?)([\w:.-]+)$/u.exec(command)?.[1];

  if (alias && Object.hasOwn(scripts, alias)) {
    return visited.includes(alias) || visited.length >= 8
      ? "unknown"
      : devInvocation(scripts[alias], scripts, [...visited, alias]);
  }

  const binary = command.replace(LOCAL_RUNNER, "");
  const portless = /^portless run (.+)$/u.exec(binary)?.[1];

  if (portless) {
    // Portless must wrap a web server, rather than help/version or a setup task.
    return webServer(portlessServer(portless)) ? "portless" : "unknown";
  }

  return webServer(binary) ? "web" : "unknown";
}

// Consume only documented flags before the server. Repeated names are aliases.
function portlessServer(command: string): string {
  const tokens = command.split(" ");
  let hasPort = false;
  let index = 0;

  while (tokens[index]?.startsWith("--")) {
    const flag = tokens[index];
    const value = tokens[index + 1] ?? "";

    if (flag === "--name") {
      if (
        value.length > 253 ||
        !value.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/iu.test(label))
      ) {
        return "";
      }
    } else if (
      flag === "--app-port" &&
      !hasPort &&
      /^[1-9]\d{0,4}$/u.test(value) &&
      Number(value) <= 65535
    ) {
      hasPort = true;
    } else {
      return "";
    }

    index += 2;
  }

  return tokens.slice(index).join(" ");
}

function webServer(command: string): boolean {
  return (
    /^(?:vite(?: dev| serve)?(?= -|$)|(?:next|astro|nuxt|react-router|cf|wrangler) dev|php spark serve)(?: |$)/u.test(
      command,
    ) && !/(?:^| )(?:--help|--version|-h|-v)(?: |$)/u.test(command)
  );
}

function inspectPortless(manifest: PackageManifest): CheckOutcome {
  const dev = manifest.scripts.dev;

  if (dev === undefined) {
    return { state: "pass", detail: "No scripts.dev declared; no default web server to check." };
  }

  const invocation = devInvocation(dev, manifest.scripts);

  if (invocation === "unknown") {
    return {
      state: "unknown",
      detail: "Review scripts.dev: indirect, custom, or compound development commands need review.",
    };
  }

  if (invocation === "web") {
    return { state: "fail", detail: "Wrap the default web dev command with portless run." };
  }

  return manifest.devDependencies.portless?.trim()
    ? { state: "pass", detail: "scripts.dev uses portless run and declares a local devDependency." }
    : { state: "fail", detail: "Install portless as a local devDependency." };
}

export function inspectLocalCli(check: LocalCliCheck, snapshot: RepoSnapshot): CheckOutcome {
  const path = joinPath(check.directory, "package.json");
  const file = readConfigFile(snapshot, path, "json");

  if (file.status !== "available") {
    return unreadableOutcome(file, path, "The package manifest is missing.");
  }

  const manifest = Manifest.safeParse(file.value);

  if (!manifest.success) {
    return { state: "unknown", path, detail: "Package scripts or dependencies could not be read." };
  }

  const outcome = inspectPortless(manifest.data);

  return { ...outcome, path };
}
