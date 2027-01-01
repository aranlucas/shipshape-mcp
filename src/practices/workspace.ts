import { z } from "zod";
import { parentPath } from "./lint-config";
import { readConfigFile } from "./repository-files";
import { isPackageManifestPath } from "./repository-paths";
import type { RepoSnapshot } from "./snapshot";

export const PackageScripts = z.object({
  name: z.string().optional(),
  // A conflicting or unrecognized Portless config cannot declare a non-server.
  portless: z.strictObject({ proxy: z.boolean() }).nullish().catch(null),
  scripts: z.record(z.string(), z.string()).default({}),
  devDependencies: z.record(z.string(), z.string()).default({}),
  dependencies: z.record(z.string(), z.string()).default({}),
});

export type WorkspaceMember = z.infer<typeof PackageScripts> & { directory: string };

// Match literal workspace directories and a single trailing wildcard segment.
// Negation, arbitrary globs and root inclusion need the package manager.
const Directories = z
  .array(
    z
      .string()
      .max(256)
      .regex(/^(?:[\w@-][\w@.-]*\/)*(?:[\w@-][\w@.-]*|\*)$/u),
  )
  .min(1)
  .max(64);

const Pnpm = z.object({
  packages: Directories,
  includeWorkspaceRoot: z.literal(false).optional(),
});

const Bun = z.object({ workspaces: z.union([Directories, z.object({ packages: Directories })]) });

export function matchesDirectory(directory: string, pattern: string): boolean {
  return pattern === "*"
    ? !directory.includes("/")
    : pattern.endsWith("/*")
      ? parentPath(directory) === pattern.slice(0, -2)
      : directory === pattern;
}

function workspacePatterns(snapshot: RepoSnapshot, manager: "pnpm" | "bun") {
  const file =
    manager === "pnpm"
      ? readConfigFile(snapshot, "pnpm-workspace.yaml", "yaml")
      : readConfigFile(snapshot, "package.json", "json");

  if (file.status !== "available") {
    return;
  }

  if (manager === "pnpm") {
    return Pnpm.safeParse(file.value).data?.packages;
  }

  const workspaces = Bun.safeParse(file.value).data?.workspaces;

  return Array.isArray(workspaces) ? workspaces : workspaces?.packages;
}

/** Resolve only declared, unambiguous workspaces at the captured commit. */
export function workspaceMembers(
  snapshot: RepoSnapshot,
  manager: "pnpm" | "bun",
): WorkspaceMember[] | undefined {
  const patterns = workspacePatterns(snapshot, manager);

  if (!patterns || !snapshot.tree || snapshot.tree.truncated) {
    return undefined;
  }

  const members: WorkspaceMember[] = [];
  const names = new Set<string>();

  for (const path of snapshot.tree.paths) {
    if (!isPackageManifestPath(path) || path === "package.json") {
      continue;
    }

    const directory = parentPath(path);

    if (!patterns.some((pattern) => matchesDirectory(directory, pattern))) {
      continue;
    }

    const file = readConfigFile(snapshot, path, "json");

    const manifest =
      file.status === "available" ? PackageScripts.safeParse(file.value).data : undefined;

    if (!manifest?.name || names.has(manifest.name)) {
      return undefined;
    }

    names.add(manifest.name);
    members.push({ ...manifest, directory });
  }

  return members.length ? members : undefined;
}
