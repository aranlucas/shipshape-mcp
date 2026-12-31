import type { CheckOutcome } from "./checks/result";
import type { RepoSnapshot } from "./snapshot";

const MAX_BYTES = 25 * 1024 * 1024;

function* assetPaths(paths: ReadonlySet<string>) {
  for (const path of paths) {
    // Check each public/ ancestor against its own app, even in nested workspaces.
    for (const match of path.matchAll(/(?:^|\/)public(?=\/)/gu)) {
      const prefix = match.index === 0 ? "" : path.slice(0, match.index + 1);

      if (paths.has(`${prefix}cloudflare.config.ts`)) {
        yield path;
        break;
      }
    }
  }
}

export function hasCloudflarePublicAssets(tree: RepoSnapshot["tree"]): boolean | "unknown" {
  if (!tree) {
    return "unknown";
  }

  if (!assetPaths(tree.paths).next().done) {
    return true;
  }

  return tree.truncated ? "unknown" : false;
}

export function inspectCloudflarePublicAssets({ tree }: RepoSnapshot): CheckOutcome {
  if (!tree) {
    return { state: "unknown", detail: "Git tree unavailable at this commit." };
  }

  let missing: string | undefined;
  let count = 0;

  for (const path of assetPaths(tree.paths)) {
    const size = tree.sizes?.get(path);

    if (size === undefined) {
      missing ??= path;
    } else if (size > MAX_BYTES) {
      return {
        state: "fail",
        path,
        expected: MAX_BYTES,
        actual: size,
        detail: "The tracked asset exceeds the 25 MiB Workers limit before HTTP compression.",
      };
    }

    count++;
  }

  if (missing) {
    return { state: "unknown", path: missing, detail: "Git did not report this file’s size." };
  }

  if (tree.truncated) {
    return { state: "unknown", detail: "The Git tree is incomplete." };
  }

  return {
    state: "pass",
    detail: `Checked ${count} tracked public ${count === 1 ? "file" : "files"}.`,
  };
}
