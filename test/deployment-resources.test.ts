import { afterEach, describe, expect, it, vi } from "vitest";
import { deploymentResources } from "@/deployment-resources";
import cloudflareConfig from "../cloudflare.config";
import manifest from "../package.json" with { type: "json" };

const config = {
  d1DatabaseId: "production-database",
  previewD1DatabaseId: "preview-database",
  previewOAuthKvId: "preview-kv",
};

it("gives each evaluation its own Worker invocation with bounded retries", () => {
  const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

  expect(worker.triggers).toContainEqual(
    expect.objectContaining({
      type: "queue",
      name: "shipshape-evaluations",
      maxBatchSize: 1,
      maxConcurrency: 1,
      maxRetries: 3,
      deadLetterQueue: "shipshape-evaluations-failed",
    }),
  );
});

describe("preview resource isolation", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    { mode: "production", isPreview: true },
    { mode: "preview", isPreview: false },
  ])(
    "isolates preview bindings and triggers with mode=$mode and isPreview=$isPreview",
    (context) => {
      vi.stubEnv("PREVIEW_D1_DATABASE_ID", config.previewD1DatabaseId);
      vi.stubEnv("PREVIEW_OAUTH_KV_ID", config.previewOAuthKvId);
      vi.stubEnv("PUBLIC_ORIGIN", "https://production.example");

      const { worker } = cloudflareConfig(context);
      expect(worker.env).toMatchObject({
        DB: { id: config.previewD1DatabaseId },
        OAUTH_KV: { id: config.previewOAuthKvId },
        EVALUATIONS: { name: "shipshape-preview-evaluations" },
        WEBHOOKS: { name: "shipshape-preview-webhooks" },
        PREVIEW_READ_ONLY: { value: "true" },
        PUBLIC_ORIGIN: { value: "" },
      });
      expect(worker.triggers).toBeUndefined();
    },
  );

  it("configures real project defaults for Workers Builds", () => {
    const resources = deploymentResources("preview", manifest.config, {});
    expect(resources.databaseId).not.toBe(manifest.config.d1DatabaseId);
    expect(resources.kvId).not.toBe(deploymentResources("production", manifest.config, {}).kvId);
    expect(resources.readOnly).toBe("true");
  });

  it("builds a preview with project defaults and no build variables", () => {
    expect(deploymentResources("preview", config, {})).toEqual({
      databaseId: config.previewD1DatabaseId,
      kvId: config.previewOAuthKvId,
      prefix: "shipshape-preview",
      readOnly: "true",
    });
  });

  it("keeps production bindings when preview overrides are present", () => {
    expect(
      deploymentResources("production", config, {
        PREVIEW_D1_DATABASE_ID: "branch-database",
        PREVIEW_OAUTH_KV_ID: "branch-kv",
      }),
    ).toMatchObject({ databaseId: config.d1DatabaseId, readOnly: "false" });
  });

  it("requires dedicated resources if project defaults are missing", () => {
    expect(() =>
      deploymentResources(
        "preview",
        { ...config, previewD1DatabaseId: "", previewOAuthKvId: "" },
        {},
      ),
    ).toThrow("Previews require");
  });

  it("rejects production bindings supplied through overrides", () => {
    const production = deploymentResources("production", config, {});
    expect(() =>
      deploymentResources("preview", config, {
        PREVIEW_D1_DATABASE_ID: config.d1DatabaseId.toUpperCase(),
      }),
    ).toThrow("must differ");
    expect(() =>
      deploymentResources("preview", config, {
        PREVIEW_OAUTH_KV_ID: production.kvId.toUpperCase(),
      }),
    ).toThrow("must differ");
  });

  it("rejects production bindings supplied through project defaults", () => {
    const production = deploymentResources("production", config, {});
    expect(() =>
      deploymentResources("preview", { ...config, previewD1DatabaseId: config.d1DatabaseId }, {}),
    ).toThrow("must differ");
    expect(() =>
      deploymentResources("preview", { ...config, previewOAuthKvId: production.kvId }, {}),
    ).toThrow("must differ");
  });

  it("allows a branch to override either preview resource independently", () => {
    expect(
      deploymentResources("preview", config, { PREVIEW_D1_DATABASE_ID: "branch-database" }),
    ).toMatchObject({ databaseId: "branch-database", kvId: config.previewOAuthKvId });
    expect(
      deploymentResources("preview", config, { PREVIEW_OAUTH_KV_ID: "branch-kv" }),
    ).toMatchObject({ databaseId: config.previewD1DatabaseId, kvId: "branch-kv" });
  });
});
