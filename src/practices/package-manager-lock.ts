import { z } from "zod";
import type { CheckOutcome } from "./checks/result";
import { readConfigFile } from "./repository-files";
import type { RepoSnapshot } from "./snapshot";

const PackagePin = z.object({
  packageManager: z.string().optional(),
  devEngines: z
    .object({
      packageManager: z.object({ name: z.string(), version: z.string().optional() }).optional(),
    })
    .optional(),
});

const manifestPath = "package.json";

const locks = [
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
  "yarn.lock",
  "package-lock.json",
  "npm-shrinkwrap.json",
];

// Permit prereleases and Corepack's integrity suffix. Numeric prerelease
// identifiers, like numeric release components, cannot have leading zeros.
function isExactVersion(value: string) {
  const match =
    /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*))?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/u.exec(
      value,
    );

  return match !== null && !match[1]?.split(".").some((part) => /^0\d+$/u.test(part));
}

function readPin(manifest: z.infer<typeof PackagePin>) {
  const alternate = manifest.devEngines?.packageManager;

  const [name, version, extra] = manifest.packageManager?.split("@") ?? [
    alternate?.name,
    alternate?.version,
  ];

  if (
    (name !== "pnpm" && name !== "bun") ||
    !version ||
    extra !== undefined ||
    !isExactVersion(version)
  ) {
    return;
  }

  if (
    alternate &&
    (alternate.name !== name ||
      (alternate.version &&
        isExactVersion(alternate.version) &&
        alternate.version.split("+")[0] !== version.split("+")[0]))
  ) {
    return;
  }

  return name;
}

/** The manifest supplies the version. Lockfiles only need tree evidence. */
export function inspectManagerLock(snapshot: RepoSnapshot): CheckOutcome {
  const file = readConfigFile(snapshot, manifestPath, "json");

  if (file.status !== "available") {
    return file.status === "missing"
      ? {
          state: "fail",
          path: manifestPath,
          pathMissing: true,
          detail: "Add the root package manifest.",
        }
      : { state: "unknown", path: manifestPath, detail: "The root manifest could not be read." };
  }

  const parsed = PackagePin.safeParse(file.value);

  if (!parsed.success) {
    return {
      state: "unknown",
      path: manifestPath,
      detail: "Review the package manager declaration.",
    };
  }

  const manager = readPin(parsed.data);

  if (!manager) {
    return {
      state: "fail",
      path: manifestPath,
      detail: "Declare one exact pnpm or Bun version in the root manifest.",
    };
  }

  const preferred = manager === "pnpm" ? "pnpm-lock.yaml" : "bun.lock";
  const tracked = locks.filter((path) => snapshot.tree?.paths.has(path));

  const matching = tracked.find(
    (path) => path === preferred || (manager === "bun" && path === "bun.lockb"),
  );

  const conflict = tracked.find((path) => path !== matching);

  if (conflict) {
    return {
      state: "fail",
      path: conflict,
      detail: "Remove the competing root lockfile and keep only the one for the pinned manager.",
    };
  }

  if (!snapshot.tree || snapshot.tree.truncated) {
    return {
      state: "unknown",
      path: preferred,
      detail: "The root lockfile inventory is incomplete.",
    };
  }

  return matching
    ? {
        state: "pass",
        path: matching,
        detail: "The pinned manager has one matching root lockfile.",
      }
    : {
        state: "fail",
        path: preferred,
        pathMissing: true,
        detail: "Commit the lockfile for the pinned root package manager.",
      };
}
