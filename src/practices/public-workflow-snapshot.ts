import { z } from "zod";
import type { GitHubSnapshotCache } from "../github/snapshot-cache";
import { MAX_ALLOWED_CONCURRENCY } from "../github/client";
import { isConfigObject, type ConfigDocument } from "./config-value";
import { pinnedWorkflowReferences, pinnedWorkflowUrl } from "./reusable-workflow";
import type { RepoSnapshot } from "./snapshot";
import { parseYaml } from "./yaml";

async function readPublicFile(url: string, maxBytes: number) {
  // No installation credentials, caller headers, redirects or private fallbacks.
  const response = await fetch(url, {
    credentials: "omit",
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
  });

  if (response.status !== 200 || response.redirected || !response.body) {
    return;
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const parts: string[] = [];
  let size = 0;

  // SAFETY: Fetch response bodies are byte streams. The Worker type also
  // includes the untyped stream used by custom Response implementations.
  const bytes = response.body as ReadableStream<Uint8Array>;

  for await (const chunk of bytes) {
    size += chunk.byteLength;

    if (size > maxBytes) {
      return;
    }

    parts.push(decoder.decode(chunk, { stream: true }));
  }

  parts.push(decoder.decode());

  return parts.join("");
}

// One hop only. Public reads get at most four slots after all repository files,
// including inherited lint configs, have consumed their part of the shared cap.
export async function readPublicWorkflows(
  snapshot: RepoSnapshot,
  remaining: number,
  maxBytes: number,
  cache?: GitHubSnapshotCache,
): Promise<ReadonlyMap<string, ConfigDocument>> {
  const loaded = new Map<string, ConfigDocument>();

  if (remaining <= 0 || !snapshot.tree || snapshot.tree.truncated) {
    return loaded;
  }

  const references = [...pinnedWorkflowReferences(snapshot)]
    .toSorted()
    .slice(0, Math.min(4, remaining, MAX_ALLOWED_CONCURRENCY));

  const file = z.string().max(maxBytes);
  await Promise.all(
    references.map(async (reference) => {
      const url = pinnedWorkflowUrl(reference);

      if (!url) {
        return;
      }

      try {
        const resource = "public-workflow/" + reference;
        const cached = await cache?.get(resource, file);
        const body = cached ?? (await readPublicFile(url, maxBytes));

        if (!body || new TextEncoder().encode(body).byteLength > maxBytes) {
          return;
        }

        const workflow = parseYaml(body);

        if (!isConfigObject(workflow)) {
          return;
        }

        loaded.set(reference, workflow);

        if (cached === undefined) {
          await cache?.put(resource, body);
        }
      } catch {
        // An absent pin leaves the caller under review. Never surface remote content.
      }
    }),
  );

  return loaded;
}
