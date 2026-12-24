import { cloudflare } from "@cloudflare/vite-plugin";
import { createServer } from "vite";
import { expect, it } from "vitest";

// @cloudflare/vite-plugin denies dev access to every file cloudflare.config.ts imports, so
// importing a Worker module there breaks `pnpm dev` while builds and Worker tests still pass.
it("serves the Worker from the Vite dev server", async () => {
  const server = await createServer({
    configFile: false,
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 0 },
    plugins: [
      cloudflare({ persistState: false, inspectorPort: false, types: { generate: false } }),
    ],
  });

  try {
    await server.listen();
    const origin = server.resolvedUrls?.local[0];
    const response = await fetch(new URL("/.well-known/oauth-protected-resource/mcp", origin));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ resource_name: "Shipshape MCP" });
  } finally {
    await server.close();
  }
}, 60_000);
