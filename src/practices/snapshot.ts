/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-parameters, anti-slop/require-readable-spacing */

import pLimit from "p-limit";
import { parseConfig, parentPath, resolvePath } from "./lint-config";
import { z } from "zod";
import {
  GitHubBranchProtectionSchema,
  GitHubBranchSchema,
  GitHubTreeSchema,
} from "../github/schemas";
import {
  MAX_ALLOWED_CONCURRENCY,
  githubErrorStatus,
  octokitGet,
  type GitHubOctokit,
} from "../github/client";
import type { GitHubSnapshotCache } from "../github/snapshot-cache";
import { protectionState, type BranchProtectionFact } from "./protection";
import {
  snapshotInputs,
  ACTION_MARKER,
  ENV_SCHEMA_MARKER,
  VERIFY_SKILL_MARKER,
  PACKAGE_MARKER,
  WORKFLOW_MARKER,
} from "./check-inputs";
import {
  isActionManifestPath,
  isEnvSchemaPath,
  isVerifySkillPath,
  isPackageManifestPath,
  isWorkflowPath,
} from "./repository-paths";
import type { Practice } from "./schema";
import { readPublicWorkflows } from "./public-workflow-snapshot";
import type { ConfigDocument } from "./config-value";
import type { StoredRepository } from "./store";

const SHA = z.string().regex(/^[a-f0-9]{40}$/u);
const ContentsFileSchema = z.object({
  type: z.literal("file"),
  encoding: z.literal("base64"),
  content: z.string(),
  size: z.number().int().nonnegative(),
});

const MAX_FILE_READS = 64;
const MAX_FILE_BYTES = 512 * 1024;
const CachedFileSchema = z.string().max(MAX_FILE_BYTES);

function decode(content: string): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(
    Uint8Array.from(atob(content.replaceAll(/\s/g, "")), (char) => char.codePointAt(0) ?? 0),
  );
}

export interface RepoSnapshot {
  repo: StoredRepository;
  headSha: string | null;
  tree: { paths: Set<string>; truncated: boolean; sizes?: ReadonlyMap<string, number> } | null;
  treeError: string | null;
  files: Map<string, string | { error: string }>;
  publicWorkflows?: ReadonlyMap<string, ConfigDocument>;
  settings: Record<string, unknown> | { error: string } | null;
  protection: Map<string, BranchProtectionFact>;
}

export interface PreloadedHead {
  sha: string | null;
  error?: string | null;
}

function readError(error: unknown): string {
  const status = githubErrorStatus(error);

  return status === undefined ? "File could not be read" : `GitHub returned HTTP ${status}`;
}

// The REST repository response omits merge settings unless the token has contents:write.
// GraphQL reports them to the read-only evaluation token. Keys are the REST names checks use.
const MERGE_SETTING_FIELDS = {
  allow_auto_merge: "autoMergeAllowed",
  allow_merge_commit: "mergeCommitAllowed",
  allow_rebase_merge: "rebaseMergeAllowed",
  allow_squash_merge: "squashMergeAllowed",
  allow_update_branch: "allowUpdateBranch",
  delete_branch_on_merge: "deleteBranchOnMerge",
  merge_commit_message: "mergeCommitMessage",
  merge_commit_title: "mergeCommitTitle",
  squash_merge_commit_message: "squashMergeCommitMessage",
  squash_merge_commit_title: "squashMergeCommitTitle",
} as const;

type MergeSettingKey = keyof typeof MERGE_SETTING_FIELDS;

const MERGE_SETTINGS_QUERY = `query ($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { ${Object.values(MERGE_SETTING_FIELDS).join(" ")} }
}`;

const MergeSettingsSchema = z.object({
  repository: z.record(z.string(), z.union([z.boolean(), z.string()]).nullable()),
});

function isMergeSettingKey(key: string): key is MergeSettingKey {
  return Object.hasOwn(MERGE_SETTING_FIELDS, key);
}

/** Adds the merge settings that checks need and REST withheld; any failure leaves them unknown. */
async function withMergeSettings(
  client: GitHubOctokit,
  repo: StoredRepository,
  settings: Record<string, unknown>,
  keys: MergeSettingKey[],
): Promise<Record<string, unknown>> {
  const missing = keys.filter((key) => !Object.hasOwn(settings, key));

  if (missing.length === 0) {
    return settings;
  }

  try {
    const { repository } = MergeSettingsSchema.parse(
      await client.graphql<unknown>(MERGE_SETTINGS_QUERY, { owner: repo.owner, name: repo.name }),
    );
    const filled = { ...settings };

    for (const key of missing) {
      const value = repository[MERGE_SETTING_FIELDS[key]];

      if (value !== undefined && value !== null) {
        filled[key] = value;
      }
    }

    return filled;
  } catch {
    return settings;
  }
}

// GitHub returns no body for this flag. Read it only after the same token has
// identified the repository, since an inaccessible repository also returns 404.
async function readDependabotAlertSetting(
  client: GitHubOctokit,
  repo: StoredRepository,
): Promise<boolean | undefined> {
  try {
    const { status } = await client.request("GET /repos/{owner}/{repo}/vulnerability-alerts", {
      owner: repo.owner,
      repo: repo.name,
    });

    return status === 204 ? true : undefined;
  } catch (error) {
    return githubErrorStatus(error) === 404 ? false : undefined;
  }
}

async function readProtection(
  client: GitHubOctokit,
  repo: StoredRepository,
  branch: string,
): Promise<BranchProtectionFact> {
  try {
    const branchResponse = await octokitGet(
      client,
      "GET /repos/{owner}/{repo}/branches/{branch}",
      { owner: repo.owner, repo: repo.name, branch },
      GitHubBranchSchema,
    );

    if (branchResponse.protected === false) {
      return { status: "unprotected" };
    }

    const protectionResponse = await octokitGet(
      client,
      "GET /repos/{owner}/{repo}/branches/{branch}/protection",
      { owner: repo.owner, repo: repo.name, branch },
      GitHubBranchProtectionSchema,
    );

    return { status: "protected", protection: protectionState(protectionResponse) };
  } catch (error) {
    const status = githubErrorStatus(error);

    return {
      status: "unknown",
      reason:
        status === undefined
          ? "Branch protection could not be read."
          : `GitHub returned HTTP ${status} for branch protection.`,
    };
  }
}

type HeadRepository = Pick<StoredRepository, "owner" | "name" | "defaultBranch">;

function headErrorMessage(status: number | undefined): string {
  return status === 409 ? "Repository has no commits" : "Repository head could not be read.";
}

export async function readHead(
  client: GitHubOctokit,
  repo: HeadRepository,
): Promise<PreloadedHead> {
  try {
    const response = await octokitGet(
      client,
      "GET /repos/{owner}/{repo}/commits/{ref}",
      { owner: repo.owner, repo: repo.name, ref: repo.defaultBranch },
      z.object({ sha: SHA }),
    );

    return { sha: response.sha };
  } catch (error) {
    return { sha: null, error: headErrorMessage(githubErrorStatus(error)) };
  }
}

function contentPaths(treePaths: Set<string>, needed: string[]): Set<string> {
  const expanded = new Set<string>();
  const expand = (matches: (path: string) => boolean, sort: boolean): void => {
    const candidates = sort ? [...treePaths].toSorted() : treePaths;

    for (const treePath of candidates) {
      if (matches(treePath)) {
        expanded.add(treePath);
      }
    }
  };

  for (const path of needed) {
    if (path === ACTION_MARKER) {
      expand(isActionManifestPath, true);
    } else if (path === ENV_SCHEMA_MARKER) {
      expand(isEnvSchemaPath, true);
    } else if (path === VERIFY_SKILL_MARKER) {
      expand(isVerifySkillPath, true);
    } else if (path === PACKAGE_MARKER) {
      expand(isPackageManifestPath, true);
    } else if (path === WORKFLOW_MARKER) {
      // Tree order is kept: the read budget makes order observable.
      expand(isWorkflowPath, false);
    } else if (treePaths.has(path)) {
      expanded.add(path);
    }
  }

  return expanded;
}

export async function takeSnapshot(
  client: GitHubOctokit,
  repo: StoredRepository,
  practices: Practice[],
  preloadedHead?: PreloadedHead,
  cache?: GitHubSnapshotCache,
): Promise<RepoSnapshot> {
  const inputs = snapshotInputs(practices, repo.defaultBranch);
  const needed = inputs.files;
  const needsSettings = inputs.settings;
  const branchNames = inputs.branches;

  const head = preloadedHead ?? (await readHead(client, repo));
  const headSha = head.sha;
  const headError = head.error ?? null;

  let tree: RepoSnapshot["tree"] = null;
  let treeError: string | null = null;

  if (!headSha) {
    treeError = headError ?? "Repository head could not be read.";
  } else if (inputs.tree) {
    try {
      const cached = await cache?.get("tree", GitHubTreeSchema);
      const data =
        cached ??
        (await octokitGet(
          client,
          "GET /repos/{owner}/{repo}/git/trees/{tree_sha}",
          { owner: repo.owner, repo: repo.name, tree_sha: headSha, recursive: "1" },
          GitHubTreeSchema,
        ));
      if (!cached && !data.truncated) {
        await cache?.put("tree", data);
      }
      const paths = new Set<string>();
      const sizes = new Map<string, number>();
      for (const entry of data.tree) {
        if (entry.type !== "blob" || entry.mode === "120000") {
          continue;
        }

        paths.add(entry.path);
        if (entry.size !== undefined) {
          sizes.set(entry.path, entry.size);
        }
      }

      tree = { paths, sizes, truncated: data.truncated };
    } catch (error) {
      const status = githubErrorStatus(error);
      treeError = status === 409 ? "Repository has no commits" : (headError ?? readError(error));
    }
  }

  const snapshot: RepoSnapshot = {
    repo,
    headSha,
    tree,
    treeError,
    files: new Map(),
    settings: null,
    protection: new Map(),
  };

  if (needsSettings) {
    try {
      const response = await octokitGet(
        client,
        "GET /repos/{owner}/{repo}",
        { owner: repo.owner, repo: repo.name },
        z.record(z.string(), z.unknown()),
      );
      const keys = practices.flatMap((practice) =>
        practice.checks.flatMap((check) => (check.type === "setting" ? [check.key] : [])),
      );
      const [settings, alertsEnabled] = await Promise.all([
        withMergeSettings(client, repo, response, keys.filter(isMergeSettingKey)),
        keys.includes("dependabot_alerts_enabled") && response.full_name === repo.fullName
          ? readDependabotAlertSetting(client, repo)
          : undefined,
      ]);

      snapshot.settings =
        alertsEnabled === undefined
          ? settings
          : { ...settings, dependabot_alerts_enabled: alertsEnabled };
    } catch (error) {
      snapshot.settings = { error: readError(error) };
    }
  }

  if (branchNames.size) {
    const protections = await Promise.all(
      [...branchNames].map(
        async (branch) => [branch, await readProtection(client, repo, branch)] as const,
      ),
    );

    snapshot.protection = new Map(protections);
  }

  if (!tree) {
    return snapshot;
  }

  const paths = contentPaths(tree.paths, needed);
  const limit = pLimit(MAX_ALLOWED_CONCURRENCY);

  const followsLint = practices.some((practice) =>
    practice.checks.some((check) => check.type === "oxforge"),
  );
  let batch = [...paths];
  let scheduled = 0;
  while (batch.length > 0) {
    const start = scheduled;
    scheduled += batch.length;
    const discovered: string[] = [];
    // Each wave discovers inherited configs; parallel reads stay inside the shared budget.
    // oxlint-disable-next-line eslint/no-await-in-loop
    await Promise.all(
      batch.map((path, batchIndex) =>
        limit(async () => {
          if (start + batchIndex >= MAX_FILE_READS) {
            snapshot.files.set(path, { error: "Read budget exceeded" });
            return;
          }

          try {
            const resource = `contents/${path}`;
            // Both schemas and local runbooks can contain private defaults.
            const fileCache = isEnvSchemaPath(path) || isVerifySkillPath(path) ? undefined : cache;
            let content = await fileCache?.get(resource, CachedFileSchema);
            if (content === undefined) {
              const response = await octokitGet(
                client,
                "GET /repos/{owner}/{repo}/contents/{path}",
                { owner: repo.owner, repo: repo.name, path, ref: headSha ?? undefined },
                ContentsFileSchema,
              );

              if (response.size > MAX_FILE_BYTES) {
                snapshot.files.set(path, { error: "File larger than 512 KB" });
                return;
              }

              content = decode(response.content);
              await fileCache?.put(resource, content);
            }
            snapshot.files.set(path, content);
            if (followsLint && /\.jsonc?$/.test(path) && !isPackageManifestPath(path)) {
              const extensions =
                z.array(z.string()).safeParse(parseConfig(content)?.extends).data ?? [];
              for (const extension of extensions) {
                const resolved = /^\.\.?\//.test(extension)
                  ? resolvePath(parentPath(path), extension)
                  : null;
                if (
                  resolved &&
                  !resolved.split("/").includes("node_modules") &&
                  tree.paths.has(resolved) &&
                  !paths.has(resolved)
                ) {
                  paths.add(resolved);
                  discovered.push(resolved);
                }
              }
            }
          } catch (error) {
            snapshot.files.set(path, { error: readError(error) });
          }
        }),
      ),
    );
    batch = discovered;
  }

  if (
    scheduled < MAX_FILE_READS &&
    practices.some((practice) =>
      practice.checks.some(
        (check) => check.type === "cloudflare-cf-cli" || check.type === "pr-workflow-efficiency",
      ),
    )
  ) {
    snapshot.publicWorkflows = await readPublicWorkflows(
      snapshot,
      MAX_FILE_READS - scheduled,
      MAX_FILE_BYTES,
      cache,
    );
  }

  return snapshot;
}
