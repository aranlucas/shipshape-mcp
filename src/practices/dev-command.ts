import { packageScriptTarget } from "./package-script";
import type { WorkspaceMember } from "./workspace";

const ENV_WRAPPER =
  /^(?:(?:pnpm|yarn) exec |npm exec -- |bun x )?varlock run (?:(?:--inject[ =]vars|--no-redact-stdout) )*-- /u;

const RUNNER = /^(?:(?:pnpm|yarn) exec |npm exec -- |bun x )/u;

export function unwrapDev(step: string) {
  // Do not strip PORT, PATH, arbitrary expansions or proxy overrides.
  return step
    .replace(/^exec /u, "")
    .replace(/^NODE_ENV=development /u, "")
    .replace(/^(?:ORIGIN=https:\/\/[a-z0-9.-]+\.localhost |DATA_DIR="\$PWD\/[\w.-]+" ){1,2}/u, "")
    .replace(ENV_WRAPPER, "")
    .replace(RUNNER, "");
}

export function devScript(member: WorkspaceMember, name: string): string | undefined {
  return packageScriptTarget("dev", member.scripts, { name, unwrap: unwrapDev });
}

function validName(value: string) {
  return (
    value.length <= 253 &&
    value.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/iu.test(label))
  );
}

function validProxyOption(flag: string, value: string): boolean {
  if (flag === "--name") {
    return validName(value);
  }

  if (flag === "--app-port") {
    return /^[1-9]\d{0,4}$/u.test(value) && Number(value) <= 65535;
  }

  return flag === "--port-var" && /^[A-Z_][A-Z0-9_]*$/u.test(value);
}

// Repeated --name flags create hostname aliases. Other options are single-use.
function portlessServer(command: string): string {
  const tokens = command.split(" ");
  const seen = new Set<string>();
  let index = 0;

  while (tokens[index]?.startsWith("--")) {
    const flag = tokens[index];

    if (flag === "--") {
      index++;
      break;
    }

    const value = tokens[index + 1] ?? "";

    if (flag !== "--name" && seen.has(flag)) {
      return "";
    }

    if (!validProxyOption(flag, value)) {
      return "";
    }

    seen.add(flag);
    index += 2;
  }

  return tokens.slice(index).join(" ");
}

function webServer(command: string): boolean {
  return (
    /^[\w@./:= -]+$/u.test(command) &&
    /^(?:vite(?: dev| serve)?(?= -|$)|(?:next|astro|nuxt|react-router|cf|wrangler|eve) dev|php spark serve|php -S [\w.-]+:\d+|expo start --web)(?: |$)/u.test(
      command,
    ) &&
    !/(?:^| )(?:--help|--version|-h|-v)(?: |$|=)/u.test(command)
  );
}

function proxiedServer(command: string, member: WorkspaceMember): boolean {
  const alias = /^(?:(?:pnpm|npm|yarn|bun) run |pnpm )([\w:.-]+)$/u.exec(command)?.[1];
  const server = alias ? devScript(member, alias) : command;

  if (
    alias &&
    /^(?:cd (?:\.\.\/)*\.\. && )?pnpm dlx netlify-cms-proxy-server$/u.test(
      member.scripts[alias]?.trim() ?? "",
    )
  ) {
    return true;
  }

  // A binary alone (e.g. cargo run) doesn't establish an HTTP listener.
  // When explicitly proxied, accept a concrete application entry point.
  return Boolean(
    server &&
    (webServer(server) ||
      /^(?:cargo run(?: --bin [\w-]+)?|go run \.\/[\w/-]+|(?:node|tsx)(?: --watch)?(?: --env-file-if-exists=[\w./-]+)? [\w./-]+\.[cm]?[jt]s|bun(?: --env-file=[\w./-]+)* (?:--bun run next dev|--watch [\w./-]+\.ts))$/u.test(
        server,
      )),
  );
}

export type DevelopmentTarget = "portless" | "unwrapped" | "missing" | "nonserver" | "unknown";

export function developmentTarget(
  command: string,
  member: WorkspaceMember,
  installed: boolean,
): DevelopmentTarget {
  if (webServer(command)) {
    return "unwrapped";
  }

  if (
    command.startsWith("portless run ") &&
    /^[\w@./:= -]+$/u.test(command) &&
    proxiedServer(portlessServer(command.slice("portless run ".length)), member)
  ) {
    return installed ? "portless" : "missing";
  }

  return "unknown";
}
