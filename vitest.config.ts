import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { TEST_PRIVATE_KEY_PEM } from "./test/helpers/app-key.ts";

const testMigrations = await readD1Migrations("./migrations");

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    sequence: { shuffle: { files: true } },
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          pool: "vmThreads",
          include: ["test/**/*.test.ts"],
          exclude: ["test/workers/**", "test/dev-server.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "dev-server",
          // The Cloudflare plugin checks file errors with instanceof, which fails across VM contexts.
          pool: "forks",
          include: ["test/dev-server.test.ts"],
        },
      },
      {
        extends: true,
        plugins: [
          cloudflareTest({
            config: true,
            miniflare: {
              bindings: {
                GITHUB_APP_ID: "12345",
                BETTER_AUTH_ISSUER: "https://auth.aranlucas.workers.dev/api/auth",
                BETTER_AUTH_JWKS_URL: "https://auth.example/api/auth/jwks",
                GITHUB_APP_PRIVATE_KEY: TEST_PRIVATE_KEY_PEM,
                GITHUB_WEBHOOK_SECRET: "synthetic-webhook-secret",
                OWNER_SUB: "auth-user-1",
                CATALOG_REPO: "aranlucas/practices",
                ALLOWED_INSTALLATION_ACCOUNTS: "6351530,343125132",
                TEST_MIGRATIONS: JSON.stringify(testMigrations),
              },
            },
          }),
        ],
        resolve: {
          alias: [
            {
              find: /^\.\/built-in-sources$/u,
              replacement: fileURLToPath(
                new URL("./test/helpers/no-built-in-sources.ts", import.meta.url),
              ),
            },
          ],
        },
        test: {
          name: "workers",
          include: ["test/workers/**/*.test.ts"],
          setupFiles: ["./test/workers/setup.ts"],
        },
      },
    ],
  },
});
