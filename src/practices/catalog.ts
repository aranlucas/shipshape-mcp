import type { AppEnv } from "../env";
import { installationClient } from "../github/app";
import { octokitGet, type GitHubClientOptions } from "../github/client";
import { z } from "zod";
import { bundledBuiltIns, type BuiltInSet } from "./built-in";
import { isLegacyDefault } from "./legacy-defaults";
import { parsePractice } from "./schema";
import {
  parseCatalogSources,
  type CatalogPractice,
  type CatalogLayer,
  type EffectiveCatalog,
} from "./catalog-definition";

export { practiceSummary, type Catalog, type CatalogPractice } from "./catalog-definition";

import { getRepository, readCatalogRow, writeCatalog } from "./store";

const MAX_BLOBS = 200;

const MAX_BLOB_BYTES = 256 * 1024;

type BlobTuple = [string, string];

export class CatalogUnavailableError extends Error {
  constructor(repo: string) {
    super(`Install the Shipshape GitHub App on ${repo}`);
    this.name = "CatalogUnavailableError";
  }
}

function definitionFiles(practice: CatalogPractice): string {
  return JSON.stringify(Object.entries(practice.files).toSorted(([a], [b]) => a.localeCompare(b)));
}

function sameDefinition(left: CatalogPractice, right: CatalogPractice): boolean {
  return (
    left.yaml === right.yaml &&
    left.instructions === right.instructions &&
    definitionFiles(left) === definitionFiles(right)
  );
}

/**
 * Built-ins first, then the catalog repository: a folder with the same id
 * overrides the built-in, a `disabled` marker turns it off, and any other
 * folder adds a custom practice. Without built-ins the version is the commit.
 */
export function composeCatalog(
  layer: CatalogLayer,
  builtIns: BuiltInSet = bundledBuiltIns(),
): EffectiveCatalog {
  const own = new Map(layer.practices.map((practice) => [practice.id, practice]));
  const turnedOff = new Set(layer.disabled);
  const builtInIds = new Set(builtIns.practices.map((practice) => practice.id));
  const practices: CatalogPractice[] = [];
  const disabled: CatalogPractice[] = [];

  for (const builtIn of builtIns.practices) {
    const override = own.get(builtIn.id);

    // A caller must not be able to mutate the bundle used to validate later reads.
    if (turnedOff.has(builtIn.id)) {
      disabled.push(structuredClone(builtIn));
    } else if (override) {
      practices.push({
        ...override,
        origin: "override",
        matchesBuiltIn: sameDefinition(override, builtIn),
      });
    } else {
      practices.push({ ...structuredClone(builtIn), origin: "built-in" });
    }
  }

  for (const practice of layer.practices) {
    if (!builtInIds.has(practice.id)) {
      practices.push({ ...practice, origin: "custom" });
    }
  }

  return {
    repo: layer.repo,
    sha: builtIns.practices.length > 0 ? `${layer.sha}+${builtIns.version}` : layer.sha,
    commit: layer.sha,
    practices: practices.toSorted((left, right) => left.id.localeCompare(right.id)),
    disabled,
  };
}

/** The recursive git tree response, with the loose fields both catalog reads and writes need. */
export const GitTreeResponseSchema = z.object({
  truncated: z.boolean(),
  tree: z.array(
    z.object({
      path: z.string(),
      mode: z.string(),
      type: z.string(),
      sha: z.string().nullable(),
      size: z.number().int().nonnegative().optional(),
    }),
  ),
});

function decodeBlob(content: string): string {
  const binary = atob(content.replaceAll(/\s/gu, ""));
  const bytes = Uint8Array.from(binary, (character) => character.codePointAt(0) ?? 0);

  if (bytes.byteLength > MAX_BLOB_BYTES) {
    throw new Error(`Catalog blob exceeds ${MAX_BLOB_BYTES} bytes`);
  }

  return new TextDecoder().decode(bytes);
}

/** Callers serving a request pass a client mode that never sleeps on rate limits. */
export async function loadCatalog(
  env: AppEnv,
  clientOptions: GitHubClientOptions = {},
): Promise<EffectiveCatalog> {
  const repoName = env.CATALOG_REPO;
  const repository = await getRepository(env.DB, repoName);

  if (!repository) {
    throw new CatalogUnavailableError(repoName);
  }

  const client = await installationClient(env, repository.installationId, clientOptions);
  const coordinates = { owner: repository.owner, repo: repository.name };

  const details = await octokitGet(
    client,
    "GET /repos/{owner}/{repo}",
    coordinates,
    z.object({ default_branch: z.string() }),
  );

  const commit = await octokitGet(
    client,
    "GET /repos/{owner}/{repo}/commits/{ref}",
    { ...coordinates, ref: details.default_branch },
    z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/iu) }),
  );

  const tree = await octokitGet(
    client,
    "GET /repos/{owner}/{repo}/git/trees/{tree_sha}",
    { ...coordinates, tree_sha: commit.sha, recursive: 1 },
    GitTreeResponseSchema,
  );

  if (tree.truncated) {
    throw new Error("Catalog tree is truncated");
  }

  const relevant = tree.tree.filter(
    (entry) =>
      entry.type === "blob" &&
      /^practices\/[^/]+\/(?:practice\.yml|instructions\.md|disabled|files\/.*)$/u.test(entry.path),
  );

  if (relevant.length > MAX_BLOBS) {
    throw new Error(`Catalog exceeds ${MAX_BLOBS} blobs`);
  }

  const blobs = await Promise.all(
    relevant.map(async (entry) => {
      if (entry.size !== undefined && entry.size > MAX_BLOB_BYTES) {
        throw new Error(`Catalog blob exceeds ${MAX_BLOB_BYTES} bytes`);
      }

      if (!entry.sha) {
        throw new Error(`Catalog blob ${entry.path} has no object id`);
      }

      const blob = await octokitGet(
        client,
        "GET /repos/{owner}/{repo}/git/blobs/{file_sha}",
        { ...coordinates, file_sha: entry.sha },
        z.object({
          content: z.string(),
          encoding: z.literal("base64"),
          size: z.number().int().nonnegative(),
        }),
      );

      if (blob.size > MAX_BLOB_BYTES) {
        throw new Error(`Catalog blob exceeds ${MAX_BLOB_BYTES} bytes`);
      }

      // SAFETY: this tuple is consumed as [path, content] immediately below.
      return [entry.path, decodeBlob(blob.content)] as BlobTuple;
    }),
  );

  // A `disabled` marker turns the folder's built-in off, whatever else the folder holds.
  const disabled = relevant
    .filter((entry) => /^practices\/[^/]+\/disabled$/u.test(entry.path))
    .map((entry) => entry.path.split("/")[1])
    .toSorted();

  const practices = parseCatalogSources(Object.fromEntries(blobs));

  const layer: CatalogLayer = {
    repo: repoName,
    sha: commit.sha,
    practices,
    disabled,
  };

  await writeCatalog(env.DB, layer, new Date().toISOString());

  return composeCatalog(layer);
}

export async function readStoredCatalog(db: D1Database): Promise<EffectiveCatalog | null> {
  const row = await readCatalogRow(db);

  if (!row?.sha) {
    return null;
  }

  // SAFETY: the catalog row is written only by writeCatalog using CatalogPractice values.
  const practices = JSON.parse(row.practices_json) as CatalogPractice[];

  // SAFETY: disabled_json is written only by writeCatalog from a string array.
  const disabled = JSON.parse(row.disabled_json) as string[];

  const builtIns = bundledBuiltIns();
  const byId = new Map(builtIns.practices.map((practice) => [practice.id, practice]));
  // Fall back to a verified successor only while the source is uninstalled.
  const previous = row.installed === 0 ? await Promise.all(practices.map(isLegacyDefault)) : [];

  const retained = practices.filter(
    (practice, index) => !previous[index] || !byId.get(practice.id)?.parsed.ok,
  );

  for (const practice of retained) {
    const builtIn = byId.get(practice.id);

    // Only this deploy's validation of the same parser inputs can replace a fresh parse.
    practice.parsed =
      builtIn && builtIn.folder === practice.folder && builtIn.yaml === practice.yaml
        ? structuredClone(builtIn.parsed)
        : parsePractice(practice.yaml, practice.folder);
  }

  const catalog = composeCatalog(
    { repo: row.repo, sha: row.sha, practices: retained, disabled },
    builtIns,
  );

  // Reinstalling the source can reactivate the original overrides at the very
  // same commit. Never reuse cached results across that transition.
  return retained.length === practices.length
    ? catalog
    : { ...catalog, sha: catalog.sha + "+defaults" };
}
