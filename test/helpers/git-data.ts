import { z } from "zod";
import type { JsonValue } from "./json";

const GitTreeEntrySchema = z.object({
  path: z.string(),
  sha: z.string().nullable().optional(),
  content: z.string().optional(),
  mode: z.string().optional(),
  type: z.string().optional(),
});

export const GitDataRequestBodySchema = z.object({
  base_tree: z.string().optional(),
  tree: z.union([z.string(), z.array(GitTreeEntrySchema)]).optional(),
  message: z.string().optional(),
  sha: z.string().optional(),
  force: z.boolean().optional(),
  parents: z.array(z.string()).optional(),
  // Installation token requests.
  repositories: z.array(z.string()).optional(),
  permissions: z.record(z.string(), z.string()).optional(),
});

export interface RecordedGitRequest {
  method: string;
  path: string;
  body: z.infer<typeof GitDataRequestBodySchema> | null;
}

const GitTreeBodySchema = z.object({ tree: z.array(GitTreeEntrySchema) });

export function gitTreeEntries(request: RecordedGitRequest | undefined) {
  return GitTreeBodySchema.parse(request?.body).tree;
}

export function treeEntries(requests: RecordedGitRequest[]) {
  const tree = requests.find(
    ({ method, path }) => method === "POST" && path.endsWith("/git/trees"),
  );

  return gitTreeEntries(tree);
}

export function commitMessage(requests: RecordedGitRequest[]) {
  const commit = requests.find(
    ({ method, path }) => method === "POST" && path.endsWith("/git/commits"),
  );

  return commit?.body?.message;
}

export const CATALOG_BASE_SHA = "b".repeat(40);

export const CATALOG_BASE_TREE_SHA = "t".repeat(40);

export const CATALOG_NEXT_TREE_SHA = "n".repeat(40);

export const CATALOG_NEXT_COMMIT_SHA = "c".repeat(40);

export interface GitTreeListing {
  truncated: boolean;
  tree: JsonValue[];
}

/** The catalog tree before a write: one husky practice with instructions and a file. */
export const huskyBaseTree: GitTreeListing = {
  truncated: false,
  tree: [
    { path: "practices/husky/practice.yml", mode: "100644", type: "blob", sha: "old-yaml" },
    {
      path: "practices/husky/instructions.md",
      mode: "100644",
      type: "blob",
      sha: "old-instructions",
    },
    { path: "practices/husky/files/pre-commit", mode: "100755", type: "blob", sha: "old-file" },
  ],
};

function catalogJson(url: URL, body: JsonValue) {
  const response = Response.json(body);
  Object.defineProperty(response, "url", { value: url.toString() });

  return response;
}

/**
 * Answers the eight GitHub routes shared by every catalog write: token, repository, base ref,
 * base commit, base tree, and the tree, commit and ref updates. Returns null for any other route.
 */
export function catalogGitDataResponse(
  method: string,
  url: URL,
  baseTree: GitTreeListing = huskyBaseTree,
): Response | null {
  const path = decodeURIComponent(url.pathname);
  const repo = "/repos/aranlucas/practices";

  if (method === "POST" && path === "/app/installations/1/access_tokens") {
    return catalogJson(url, { token: "installation-token", expires_at: "2030-01-01T00:00:00Z" });
  }

  if (method === "GET" && path === repo) {
    return catalogJson(url, { default_branch: "main" });
  }

  if (method === "GET" && path === `${repo}/git/ref/heads/main`) {
    return catalogJson(url, { object: { sha: CATALOG_BASE_SHA, type: "commit" } });
  }

  if (method === "GET" && path === `${repo}/git/commits/${CATALOG_BASE_SHA}`) {
    return catalogJson(url, { tree: { sha: CATALOG_BASE_TREE_SHA } });
  }

  if (method === "GET" && path === `${repo}/git/trees/${CATALOG_BASE_TREE_SHA}`) {
    return catalogJson(url, { truncated: baseTree.truncated, tree: baseTree.tree });
  }

  if (method === "POST" && path === `${repo}/git/trees`) {
    return catalogJson(url, { sha: CATALOG_NEXT_TREE_SHA });
  }

  if (method === "POST" && path === `${repo}/git/commits`) {
    return catalogJson(url, { sha: CATALOG_NEXT_COMMIT_SHA });
  }

  if (method === "PATCH" && path === `${repo}/git/refs/heads/main`) {
    return catalogJson(url, { object: { sha: CATALOG_NEXT_COMMIT_SHA } });
  }

  return null;
}
