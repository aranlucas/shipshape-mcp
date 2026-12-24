// Runs the Worker locally with fake credentials. It writes access tokens for the owner and for a
// stranger to .cloudflare/verify; worker.ts serves the matching key and a GitHub fixture.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
import { TEST_PRIVATE_KEY_PEM } from "../../test/helpers/app-key.ts";
import { authTokenFixture } from "../../test/helpers/auth-token.ts";

const origin = "http://127.0.0.1:5310";

const state = fileURLToPath(new URL("../../.cloudflare/verify", import.meta.url));

export default defineConfig(async () => {
  const auth = await authTokenFixture();
  const claims = { aud: `${origin}/mcp`, exp: Math.floor(Date.now() / 1000) + 3600 };
  await mkdir(state, { recursive: true });
  await writeFile(`${state}/owner-token`, await auth.sign(claims));
  await writeFile(`${state}/stranger-token`, await auth.sign({ ...claims, sub: "auth-user-2" }));

  const vars = {
    PUBLIC_ORIGIN: origin,
    BETTER_AUTH_JWKS_URL: auth.jwksUrl,
    VERIFY_JWKS: JSON.stringify(auth.jwks),
    OWNER_SUB: "auth-user-1",
    GITHUB_APP_PRIVATE_KEY: TEST_PRIVATE_KEY_PEM,
    GITHUB_WEBHOOK_SECRET: "verify-only-webhook-secret",
  };

  return {
    server: { host: "127.0.0.1", port: 5310, strictPort: true },
    plugins: [
      {
        // @cloudflare/vite-plugin 2.2.3 denies dev access to every import of cloudflare.config.ts,
        // including this file the Worker needs, so `pnpm dev` fails on it too.
        name: "load-config-import",
        load: (id: string) =>
          id.endsWith("/src/deployment-settings.ts") ? readFile(id, "utf8") : null,
      },
      cloudflare({
        persistState: { path: state },
        types: { generate: false },
        config: (loaded) => ({
          ...loaded,
          worker: {
            ...loaded.worker,
            entrypoint: fileURLToPath(new URL("worker.ts", import.meta.url)),
            env: {
              ...loaded.worker.env,
              ...Object.fromEntries(
                Object.entries(vars).map(([name, value]) => [name, { type: "text", value }]),
              ),
            },
          },
        }),
      }),
    ],
  };
});
