// Runs the Worker locally with fake credentials. It writes access tokens for the owner and for a
// stranger to VERIFY_STATE; worker.ts serves the matching key and a GitHub fixture.
// Portless picks the port and sets PORTLESS_URL, the public origin and token audience.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
import { z } from "zod";
import { TEST_PRIVATE_KEY_PEM } from "../../test/helpers/app-key.ts";
import { authTokenFixture } from "../../test/helpers/auth-token.ts";

const { PORTLESS_URL: origin, VERIFY_STATE: state } = z
  .object({ PORTLESS_URL: z.url(), VERIFY_STATE: z.string().min(1) })
  .parse(process.env);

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
    // Vite allows one dev server per cache folder.
    cacheDir: join(state, "vite"),
    plugins: [
      cloudflare({
        persistState: { path: state },
        // Servers that start together race for the default inspector port.
        inspectorPort: false,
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
