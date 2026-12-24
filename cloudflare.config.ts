import { bindings, defineConfig, triggers } from "cf/config";
import manifest from "./package.json" with { type: "json" };
import * as entrypoint from "./src/index" with { type: "cf-worker" };
import { deploymentResources } from "./src/deployment-resources.ts";

// Vite's dev server refuses to load any file this config imports, so never import a module the
// Worker also uses. The Worker reads shared values, such as this one, from its bindings.
const DAILY_SWEEP_CRON = "0 13 * * *";

export default defineConfig(({ isPreview, mode: buildMode }) => {
  // A native Preview can use Vite's default production mode.
  const mode = isPreview ? "preview" : (buildMode ?? "production");
  const resources = deploymentResources(mode, manifest.config, process.env);

  return {
    worker: {
      name: "shipshape-mcp",
      compatibilityDate: "2026-08-30",
      compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
      entrypoint,
      observability: {
        enabled: true,
        logs: {
          enabled: true,
          headSamplingRate: 1,
          invocationLogs: true,
        },
        traces: {
          enabled: true,
          headSamplingRate: 0.05,
        },
      },
      assets: {
        // Hashed bundles are public; the HTML shell and API go through the Worker's session check.
        runWorkerFirst: ["/app", "/app/*", "!/app/assets/*"],
      },
      // Preview uploads reject the triggers field, so previews (built with
      // `--mode preview`) serve requests but never consume the queue or run the sweep.
      triggers:
        mode === "preview"
          ? undefined
          : [
              triggers.queue({
                name: "shipshape-evaluations",
                // CPU is metered per invocation, even when jobs run concurrently.
                maxBatchSize: 1,
                maxConcurrency: 1,
                maxRetries: 3,
                deadLetterQueue: "shipshape-evaluations-failed",
              }),
              triggers.queue({
                name: "shipshape-webhooks",
                maxBatchSize: 1,
                maxConcurrency: 1,
                maxRetries: 5,
                deadLetterQueue: "shipshape-webhooks-failed",
              }),
              triggers.scheduled({ schedule: DAILY_SWEEP_CRON }),
              triggers.scheduled({ schedule: "* * * * *" }),
            ],
      env: {
        DAILY_SWEEP_CRON: bindings.text(DAILY_SWEEP_CRON),
        PREVIEW_READ_ONLY: bindings.text(resources.readOnly),
        PUBLIC_ORIGIN: bindings.text(
          mode === "preview"
            ? ""
            : (process.env.PUBLIC_ORIGIN ??
                (mode === "development" ? process.env.PORTLESS_URL : undefined) ??
                "https://shipshape-mcp.aranlucas.workers.dev"),
        ),
        GITHUB_APP_ID: bindings.text(process.env.GITHUB_APP_ID ?? "5337206"),
        BETTER_AUTH_ISSUER: bindings.text("https://auth.aranlucas.workers.dev/api/auth"),
        BETTER_AUTH_JWKS_URL: bindings.text("https://auth.aranlucas.workers.dev/api/auth/jwks"),
        MCP_ALLOWED_ORIGINS: bindings.text(process.env.MCP_ALLOWED_ORIGINS ?? "[]"),
        OWNER_SUB: bindings.secret(),
        CATALOG_REPO: bindings.text(process.env.CATALOG_REPO ?? "aranlucas/practices"),
        // The App is public so it can be installed on an organization; only these
        // accounts' installations are read. Numeric account IDs (aranlucas,
        // sidequest-labs): a login can be renamed and then registered by someone else.
        ALLOWED_INSTALLATION_ACCOUNTS: bindings.text(
          process.env.ALLOWED_INSTALLATION_ACCOUNTS ?? "6351530,343125132",
        ),
        GITHUB_APP_PRIVATE_KEY: bindings.secret(),
        GITHUB_WEBHOOK_SECRET: bindings.secret(),
        // Retains its deployed name: caches installation tokens, dashboard clients and sessions.
        OAUTH_KV: bindings.kv({
          id: resources.kvId,
        }),
        ASSETS: bindings.assets(),
        // Preview uploads need the database ID; a name-only D1 binding is omitted.
        DB: bindings.d1({ name: resources.prefix, id: resources.databaseId }),
        EVALUATIONS: bindings.queue({ name: `${resources.prefix}-evaluations` }),
        WEBHOOKS: bindings.queue({ name: `${resources.prefix}-webhooks` }),
      },
    },
  };
});
