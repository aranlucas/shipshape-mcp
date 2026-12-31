import type { RepoSnapshot } from "@/practices/snapshot";
import type { StoredRepository } from "@/practices/store";
import type { BranchProtectionFact } from "@/practices/protection";

export type SnapshotValue =
  | string
  | number
  | boolean
  | null
  | SnapshotValue[]
  | { [key: string]: SnapshotValue };

export const snapshotRepository: StoredRepository = {
  fullName: "octo/demo",
  owner: "octo",
  name: "demo",
  installationId: 42,
  private: false,
  archived: false,
  fork: false,
  language: "TypeScript",
  defaultBranch: "main",
  pushedAt: "2026-08-29T00:00:00Z",
  url: "https://github.com/octo/demo",
};

export function repositoryNamed(fullName: string, installationId = 1): StoredRepository {
  const [owner = "owner", name = "repo"] = fullName.split("/");

  return {
    fullName,
    owner,
    name,
    installationId,
    private: false,
    archived: false,
    fork: false,
    language: "TypeScript",
    defaultBranch: "main",
    pushedAt: "2026-10-15T12:00:00Z",
    url: `https://github.com/${fullName}`,
  };
}

export interface SnapshotOptions {
  paths?: Iterable<string>;
  sizes?: ReadonlyMap<string, number>;
  files?: Readonly<Record<string, string | { error: string }>>;
  settings?: Record<string, SnapshotValue> | { error: string } | null;
  truncated?: boolean;
  protection?: Record<string, BranchProtectionFact>;
  tree?: null;
  repo?: StoredRepository;
}

export function makeSnapshot(options: SnapshotOptions = {}): RepoSnapshot {
  const tree =
    options.tree === null
      ? null
      : {
          paths: new Set(options.paths ?? []),
          sizes: options.sizes,
          truncated: options.truncated ?? false,
        };

  return {
    repo: options.repo ?? snapshotRepository,
    headSha: "a".repeat(40),
    tree,
    treeError: null,
    files: new Map(Object.entries(options.files ?? {})),
    settings: options.settings ?? null,
    protection: new Map(Object.entries(options.protection ?? {})),
  };
}
