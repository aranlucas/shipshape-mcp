import { logger } from "./logger";
import type { AppEnv } from "./env";
import { syncInventory } from "./inventory/sync";
import { pruneSnapshotCache } from "./github/snapshot-cache";
import { CatalogUnavailableError, loadCatalog } from "./practices/catalog";
import { enqueueRepositories } from "./queue";
import { listRepositories, readCatalogRow, type StoredRepository } from "./practices/store";

async function inventoryForTrigger(env: AppEnv): Promise<StoredRepository[]> {
  try {
    return await syncInventory(env);
  } catch {
    logger.error("GitHub inventory refresh failed; using stored inventory");

    return listRepositories(env.DB);
  }
}

async function refreshSweepCatalog(env: AppEnv): Promise<void> {
  try {
    await loadCatalog(env);
  } catch (error) {
    if (!(error instanceof CatalogUnavailableError)) {
      throw error;
    }

    // Keep the last known overrides and disabled practices for this catalog only.
    const stored = await readCatalogRow(env.DB);

    if (!stored?.sha || stored.repo.toLowerCase() !== env.CATALOG_REPO.toLowerCase()) {
      throw error;
    }

    logger.warn({ category: error.name, loadedAt: stored.loaded_at }, "sweep_using_stored_catalog");
  }
}

export async function handleScheduled(env: AppEnv): Promise<void> {
  await pruneSnapshotCache(env.DB);
  const repos = await inventoryForTrigger(env);
  await refreshSweepCatalog(env);
  await enqueueRepositories(env, repos, "sweep");
}
