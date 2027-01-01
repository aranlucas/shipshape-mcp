import { matchesDirectory, workspaceMembers, type WorkspaceMember } from "./workspace";
import type { RepoSnapshot } from "./snapshot";

// Resolve only literal names, simple paths, and the single-segment globs also
// understood by workspaceMembers. Never evaluate a package-supplied regex.
const FILTER = / --filter ("\.\/[\w./*-]+"|\.\/[\w./-]+|(?:@[\w.-]+\/)?[\w.-]+)/gu;

function selectedPackages(command: string, members: WorkspaceMember[]) {
  const directory = /^pnpm --dir ([\w./-]+) (?:run )?dev$/u.exec(command)?.[1];

  if (directory) {
    return members.filter((member) => member.directory === directory.replace(/^\.\//u, ""));
  }

  const selectors = [...command.matchAll(FILTER)];
  const prefix = command.startsWith("pnpm --parallel ") ? "pnpm --parallel" : "pnpm";
  const selected = prefix + selectors.map(([flag]) => flag).join("");

  if (
    selectors.length === 0 ||
    selectors.length > 16 ||
    (command !== selected + " dev" && command !== selected + " run dev")
  ) {
    return;
  }

  const targets = new Set<WorkspaceMember>();

  for (const [, raw] of selectors) {
    const selector = raw.replaceAll('"', "");

    const matches = members.filter((member) =>
      selector.startsWith("./")
        ? matchesDirectory(member.directory, selector.slice(2))
        : member.name === selector,
    );

    if (!matches.length) {
      return;
    }

    for (const member of matches) {
      targets.add(member);
    }
  }

  return [...targets];
}

export function developmentPackages(command: string, snapshot: RepoSnapshot) {
  if (command === "bun run --parallel --filter '*' dev") {
    return workspaceMembers(snapshot, "bun")?.filter((member) =>
      Object.hasOwn(member.scripts, "dev"),
    );
  }

  if (!/^pnpm --(?:dir|parallel|filter) /u.test(command)) {
    return;
  }

  const members = workspaceMembers(snapshot, "pnpm");

  return members && selectedPackages(command, members);
}
