import {
  createExecutionContext,
  createScheduledController,
  env,
  waitOnExecutionContext,
} from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { queueSendResponse } from "@test/helpers/queue";
import { snapshotRepository } from "@test/helpers/snapshot";
import type { AppEnv } from "@/env";
import worker from "@/index";
import * as inventory from "@/inventory/sync";
import { logger } from "@/logger";
import * as catalog from "@/practices/catalog";
import { readCatalogRow, upsertRepositories, writeCatalog } from "@/practices/store";
import { handleMaintenance, handleScheduled } from "@/scheduled";
import { BUILT_IN_SOURCES } from "@test/helpers/no-built-in-sources";
import { bundledBuiltIns } from "@/practices/built-in";

// SAFETY: cloudflare:test provides the Worker bindings for the scheduled sweep.
const appEnv = env as AppEnv;

const stored = {
  repo: "AranLucas/Practices",
  sha: "a".repeat(40),
  practices: [],
  disabled: ["pinned-actions"],
};

describe("daily evaluation sweep", () => {
  let sendBatch: MockInstance<AppEnv["EVALUATIONS"]["sendBatch"]>;

  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM repositories"),
      env.DB.prepare("DELETE FROM catalog"),
    ]);
    await upsertRepositories(env.DB, [snapshotRepository], "2026-10-01T00:00:00Z");
    vi.spyOn(inventory, "syncInventory").mockResolvedValue([snapshotRepository]);
    sendBatch = vi.spyOn(appEnv.EVALUATIONS, "sendBatch").mockResolvedValue(queueSendResponse);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("warns and queues work against the last matching catalog when it leaves inventory", async () => {
    await writeCatalog(env.DB, stored, "2026-10-01T00:00:00Z");
    const before = await readCatalogRow(env.DB);
    const warning = vi.spyOn(logger, "warn");

    await handleScheduled(appEnv);

    expect(warning).toHaveBeenCalledWith(
      expect.objectContaining({
        category: "CatalogUnavailableError",
        loadedAt: "2026-10-01T00:00:00Z",
      }),
      "sweep_using_stored_catalog",
    );
    expect(await readCatalogRow(env.DB)).toEqual(before);
    expect(sendBatch.mock.calls.flatMap(([batch]) => [...batch])).toMatchObject([
      { body: { repo: snapshotRepository.fullName, reason: "sweep" } },
    ]);
  });

  it.each([
    { cron: "0 13 * * *", sweeps: 1 },
    { cron: "* * * * *", sweeps: 0 },
  ])("runs $sweeps sweeps for the $cron trigger", async ({ cron, sweeps }) => {
    await writeCatalog(env.DB, stored, "2026-10-01T00:00:00Z");
    const ctx = createExecutionContext();

    worker.scheduled(createScheduledController({ cron }), appEnv, ctx);
    await waitOnExecutionContext(ctx);

    expect(inventory.syncInventory).toHaveBeenCalledTimes(sweeps);
  });

  describe("deployed practice changes", () => {
    const path = "practices/husky/practice.yml";

    beforeEach(() => {
      BUILT_IN_SOURCES[path] =
        "version: 1\nid: husky\ntitle: Husky\nsummary: Keep hooks\nkind: files\nchecks:\n  - type: file-exists\n    path: .husky/pre-commit\n";
    });

    afterEach(() => {
      delete BUILT_IN_SOURCES[path];
      bundledBuiltIns();
    });

    it("queues once per version on the existing maintenance trigger, without a sweep", async () => {
      await writeCatalog(env.DB, stored, "2026-10-01T00:00:00Z");
      const ctx = createExecutionContext();

      worker.scheduled(createScheduledController({ cron: "* * * * *" }), appEnv, ctx);
      await waitOnExecutionContext(ctx);
      await handleMaintenance(appEnv);

      expect(inventory.syncInventory).not.toHaveBeenCalled();
      expect(sendBatch.mock.calls.flatMap(([batch]) => [...batch])).toMatchObject([
        { body: { repo: snapshotRepository.fullName, reason: "catalog" } },
      ]);
      expect(await env.DB.prepare("SELECT built_in_version FROM catalog").first()).toEqual({
        built_in_version: bundledBuiltIns().version,
      });
    });

    it("leaves missing catalogs and read-only previews alone", async () => {
      await handleMaintenance(appEnv);
      await writeCatalog(env.DB, stored, "2026-10-01T00:00:00Z");
      await handleMaintenance({ ...appEnv, PREVIEW_READ_ONLY: "true" });

      expect(sendBatch).not.toHaveBeenCalled();
      expect(await env.DB.prepare("SELECT built_in_version FROM catalog").first()).toEqual({
        built_in_version: null,
      });
    });
  });

  it.each(["missing", "unversioned", "different"])(
    "rejects a %s saved catalog when the live one is absent",
    async (state) => {
      if (state === "different") {
        await writeCatalog(env.DB, { ...stored, repo: "octo/other" }, "2026-10-01T00:00:00Z");
      } else if (state === "unversioned") {
        await env.DB.prepare("INSERT INTO catalog (id, repo) VALUES (1, ?)")
          .bind(stored.repo)
          .run();
      }

      await expect(handleScheduled(appEnv)).rejects.toBeInstanceOf(catalog.CatalogUnavailableError);
      expect(sendBatch).not.toHaveBeenCalled();
    },
  );

  it("propagates other catalog failures even with a matching saved copy", async () => {
    await writeCatalog(env.DB, stored, "2026-10-01T00:00:00Z");
    vi.spyOn(catalog, "loadCatalog").mockRejectedValue(new Error("Catalog tree is truncated"));

    await expect(handleScheduled(appEnv)).rejects.toThrow("Catalog tree is truncated");
    expect(sendBatch).not.toHaveBeenCalled();
  });
});
