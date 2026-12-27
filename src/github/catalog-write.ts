/* oxlint-disable anti-slop/require-readable-spacing */

import { z } from "zod";

import type { AppEnv } from "../env";
import { installationClient } from "./app";
import type { GitHubOctokit } from "./client";
import { bundledBuiltIns } from "../practices/built-in";
import { GitTreeResponseSchema } from "../practices/catalog";
import { PracticeAlreadyExistsError } from "../practices/catalog-definition";
import { getRepository } from "../practices/store";
import { PracticeIdSchema, RepoPath } from "../practices/schema";

const GitHubRefSchema = z.object({
  object: z.object({ sha: z.string(), type: z.string().optional() }),
});
const GitHubCommitSchema = z.object({ tree: z.object({ sha: z.string() }) });
const GitHubShaSchema = z.object({ sha: z.string() });

export class CatalogWriteRefusedError extends Error {
  constructor(owner: string, repo: string) {
    super(
      `Catalog writes are only allowed for the configured catalog repository (${owner}/${repo})`,
    );
    this.name = "CatalogWriteRefusedError";
  }
}

export interface CatalogChange {
  createOnly?: true;
  practiceId: string;
  delete?: boolean;
  /** With delete: leave a `disabled` marker so the built-in practice stays off. */
  disable?: boolean;
  yaml?: string;
  instructions?: string | null;
  files?: Array<{ path: string; content: string }>;
}

interface TreeEntry {
  path: string;
  mode?: string;
  type?: string;
  sha?: string | null;
  content?: string;
}

type WriteParameters = Record<string, string | number | boolean | TreeEntry[] | string[]>;

export function assertCatalogWrite(
  env: Pick<AppEnv, "CATALOG_REPO">,
  owner: string,
  repo: string,
): void {
  const configured = env.CATALOG_REPO.toLowerCase();

  // Both the two-component shape and the match are needed: the configured name is a plain string.
  if (!/^[^/]+\/[^/]+$/u.test(configured) || configured !== `${owner}/${repo}`.toLowerCase()) {
    throw new CatalogWriteRefusedError(owner, repo);
  }
}

function validatePath(path: string): void {
  if (!RepoPath.safeParse(path).success) {
    throw new Error("Catalog file path is invalid");
  }
}

async function writeRequest<T>(
  env: Pick<AppEnv, "CATALOG_REPO">,
  client: GitHubOctokit,
  owner: string,
  repo: string,
  route: `POST ${string}` | `PATCH ${string}`,
  parameters: WriteParameters,
  schema: z.ZodType<T>,
): Promise<T> {
  assertCatalogWrite(env, owner, repo);
  const response = await client.request(route, parameters);

  return schema.parse(response.data);
}

function canonicalFilePath(path: string): string {
  validatePath(path);

  return `files/${path}`;
}

function textEntry(path: string, content: string): TreeEntry {
  return { path, mode: "100644", type: "blob", content };
}

function deletionEntry(entry: TreeEntry): TreeEntry {
  return {
    path: entry.path,
    mode: entry.mode,
    type: entry.type,
    sha: null,
  };
}

export async function commitCatalogChange(env: AppEnv, change: CatalogChange): Promise<string> {
  if (!PracticeIdSchema.safeParse(change.practiceId).success) {
    throw new Error("Practice id is invalid");
  }

  if (change.createOnly && bundledBuiltIns().practices.some(({ id }) => id === change.practiceId)) {
    throw new PracticeAlreadyExistsError(change.practiceId);
  }

  if (change.files !== undefined) {
    const seen = new Set<string>();

    for (const file of change.files) {
      const path = canonicalFilePath(file.path);

      if (seen.has(path)) {
        throw new Error("Catalog file paths must be unique");
      }

      seen.add(path);
    }
  }

  const repository = await getRepository(env.DB, env.CATALOG_REPO);

  if (!repository) {
    throw new Error("Catalog repository is not installed");
  }

  const owner = repository.owner;
  const repo = repository.name;
  assertCatalogWrite(env, owner, repo);
  // GitHub limits this token to contents:write on the catalog repository alone.
  const client = await installationClient(env, repository.installationId, {
    retry: false,
    access: { kind: "catalog-write", repository: repo },
  });
  const coordinates = { owner, repo };
  const details = z
    .object({ default_branch: z.string().min(1) })
    .parse((await client.request("GET /repos/{owner}/{repo}", coordinates)).data);
  const branch = details.default_branch;
  const ref = await client.request("GET /repos/{owner}/{repo}/git/ref/{ref}", {
    ...coordinates,
    ref: `heads/${branch}`,
  });
  const base = GitHubRefSchema.parse(ref.data).object.sha;
  const commit = await client.request("GET /repos/{owner}/{repo}/git/commits/{commit_sha}", {
    ...coordinates,
    commit_sha: base,
  });
  const baseTreeSha = GitHubCommitSchema.parse(commit.data).tree.sha;
  const tree = await client.request("GET /repos/{owner}/{repo}/git/trees/{tree_sha}", {
    ...coordinates,
    tree_sha: baseTreeSha,
    recursive: "1",
  });
  const parsedTree = GitTreeResponseSchema.parse(tree.data);

  if (parsedTree.truncated) {
    throw new Error("Catalog tree is truncated");
  }

  const baseEntries = parsedTree.tree;
  const folder = `practices/${change.practiceId}`;
  const prefix = `${folder}/`;
  const current = baseEntries.filter((entry) => entry.path.startsWith(prefix));

  // Check the tree we commit against. A later concurrent commit blocks the non-forced ref update.
  if (
    change.createOnly &&
    (current.length > 0 || baseEntries.some(({ path }) => path === folder))
  ) {
    throw new PracticeAlreadyExistsError(change.practiceId);
  }

  const currentBlobs = current.filter((entry) => entry.type === "blob");
  const entries: TreeEntry[] = [];

  const marker = `${prefix}disabled`;

  if (change.delete) {
    // The marker blob below replaces any existing one; a tree can't list a path twice.
    entries.push(
      ...currentBlobs
        .filter((entry) => !(change.disable && entry.path === marker))
        .map(deletionEntry),
    );

    if (change.disable) {
      entries.push(
        textEntry(
          marker,
          "Turned off in Shipshape. Delete this folder to turn the built-in practice back on.\n",
        ),
      );
    }
  } else {
    // Saving a practice turns a disabled built-in back on with the saved definition.
    entries.push(...currentBlobs.filter((entry) => entry.path === marker).map(deletionEntry));

    if (change.yaml !== undefined) {
      entries.push(textEntry(`${prefix}practice.yml`, change.yaml));
    }

    if (change.instructions !== undefined) {
      const path = `${prefix}instructions.md`;

      if (change.instructions === null) {
        const existing = currentBlobs.find((entry) => entry.path === path);

        if (existing) {
          entries.push(deletionEntry(existing));
        }
      } else {
        entries.push(textEntry(path, change.instructions));
      }
    }

    if (change.files !== undefined) {
      const desiredFiles = new Set(
        change.files.map((file) => `${prefix}${canonicalFilePath(file.path)}`),
      );

      for (const entry of currentBlobs) {
        if (entry.path.startsWith(`${prefix}files/`) && !desiredFiles.has(entry.path)) {
          entries.push(deletionEntry(entry));
        }
      }

      for (const file of change.files) {
        const path = `${prefix}${canonicalFilePath(file.path)}`;
        entries.push(textEntry(path, file.content));
      }
    }
  }

  const createdTree = await writeRequest(
    env,
    client,
    owner,
    repo,
    "POST /repos/{owner}/{repo}/git/trees",
    { ...coordinates, base_tree: baseTreeSha, tree: entries },
    GitHubShaSchema,
  );
  const message = change.disable
    ? `practice(${change.practiceId}): turn off built-in from dashboard`
    : change.delete
      ? `practice(${change.practiceId}): delete from dashboard`
      : `practice(${change.practiceId}): update from dashboard`;
  const createdCommit = await writeRequest(
    env,
    client,
    owner,
    repo,
    "POST /repos/{owner}/{repo}/git/commits",
    { ...coordinates, message, tree: createdTree.sha, parents: [base] },
    GitHubShaSchema,
  );
  await writeRequest(
    env,
    client,
    owner,
    repo,
    "PATCH /repos/{owner}/{repo}/git/refs/{ref}",
    { ...coordinates, ref: `heads/${branch}`, sha: createdCommit.sha, force: false },
    GitHubRefSchema,
  );

  return createdCommit.sha;
}
