import { verify } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { GITHUB_API_VERSION } from "@/config";
import { createAppJwt, InstallationUnavailableError, installationToken } from "@/github/app";
import { TEST_PRIVATE_KEY_PEM, TEST_PUBLIC_KEY_PEM } from "@test/helpers/app-key";
import { memoryKv } from "@test/helpers/oauth-state";
import type { OAuthStateStore } from "@/oauth-security";

function createTestEnv(kv: OAuthStateStore): Parameters<typeof installationToken>[0] {
  // SAFETY: memoryKv implements every KV operation used by installationToken.
  return {
    OAUTH_KV: kv as Parameters<typeof installationToken>[0]["OAUTH_KV"],
    GITHUB_APP_ID: "1",
    GITHUB_APP_PRIVATE_KEY: TEST_PRIVATE_KEY_PEM,
  };
}

function decode(part: string): Record<string, string | number> {
  // SAFETY: JWT header and payload are JSON objects created by createAppJwt.
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<
    string,
    string | number
  >;
}

const TokenRequestBodySchema = z.strictObject({
  repositories: z.array(z.string()).optional(),
  permissions: z.record(z.string(), z.enum(["read", "write"])),
});

function tokenRequestBody(init?: RequestInit): z.infer<typeof TokenRequestBodySchema> {
  return TokenRequestBodySchema.parse(JSON.parse(z.string().parse(init?.body)));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("createAppJwt", () => {
  it("signs an RS256 JWT with exact GitHub timing claims", async () => {
    const jwt = await createAppJwt("12345", TEST_PRIVATE_KEY_PEM, 1_800_000_000);
    const [header = "", payload = "", signature = ""] = jwt.split(".");

    expect(decode(header)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(decode(payload)).toEqual({
      iss: "12345",
      iat: 1_799_999_940,
      exp: 1_800_000_540,
    });

    const verified = verify(
      "RSA-SHA256",
      Buffer.from(`${header}.${payload}`),
      TEST_PUBLIC_KEY_PEM,
      Buffer.from(signature, "base64url"),
    );

    expect(verified).toBe(true);
  });

  it("rejects PKCS#1 keys with conversion guidance", async () => {
    const rsaLabel = "RSA";
    const marker = `-----BEGIN ${rsaLabel} PRIVATE KEY-----`;

    await expect(
      createAppJwt("1", `${marker}\nAAAA\n-----END ${rsaLabel} PRIVATE KEY-----`),
    ).rejects.toThrow(/openssl pkcs8 -topk8/);
  });
});

describe("installationToken", () => {
  it("POSTs a JWT request, caches the token, and uses the exact safety TTL", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2029-12-31T23:00:00.000Z"));

    const kv = memoryKv();
    const put = vi.spyOn(kv, "put");

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(
          JSON.stringify({ token: "installation-token", expires_at: "2030-01-01T00:00:00Z" }),
          { status: 201 },
        ),
      );

    const env = createTestEnv(kv);
    const first = await installationToken(env, 42);
    const second = await installationToken(env, 42);
    const [input, init] = fetchMock.mock.calls[0] ?? [];
    const headers = new Headers(init?.headers);
    const authorization = headers.get("Authorization");

    expect(first).toBe("installation-token");
    expect(second).toBe("installation-token");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(input).toBe("https://api.github.com/app/installations/42/access_tokens");
    expect(init?.method).toBe("POST");
    expect(authorization).toMatch(/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u);
    expect(headers.get("User-Agent")).toBe("shipshape-mcp");
    expect(headers.get("X-GitHub-Api-Version")).toBe(GITHUB_API_VERSION);
    // Without explicit permissions GitHub grants every App permission, contents:write included.
    expect(tokenRequestBody(init)).toEqual({
      permissions: { administration: "read", contents: "read", metadata: "read" },
    });
    await expect(kv.get("app:installation-token:42:read")).resolves.toBe("installation-token");
    expect(put).toHaveBeenCalledWith("app:installation-token:42:read", "installation-token", {
      expirationTtl: 3_300,
    });
  });

  it("ignores a token cached under the old all-permission key", async () => {
    const kv = memoryKv();

    await kv.put("app:installation-token:42", "all-permission-token");

    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ token: "read-token", expires_at: "2030-01-01T00:00:00Z" }), {
        status: 201,
      }),
    );

    await expect(installationToken(createTestEnv(kv), 42)).resolves.toBe("read-token");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("mints catalog write tokens for one repository on every write and never stores them", async () => {
    const kv = memoryKv();
    const put = vi.spyOn(kv, "put");

    // A cached read token must not stand in for a write token.
    await kv.put("app:installation-token:1:read", "read-only-token");
    put.mockClear();

    let minted = 0;

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      minted += 1;

      return Promise.resolve(
        new Response(
          JSON.stringify({ token: `write-token-${minted}`, expires_at: "2030-01-01T00:00:00Z" }),
          { status: 201 },
        ),
      );
    });

    const access = { kind: "catalog-write", repository: "practices" } as const;
    const env = createTestEnv(kv);

    await expect(installationToken(env, 1, access)).resolves.toBe("write-token-1");
    await expect(installationToken(env, 1, access)).resolves.toBe("write-token-2");
    expect(put).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.map(([, init]) => tokenRequestBody(init))).toEqual([
      { repositories: ["practices"], permissions: { contents: "write", metadata: "read" } },
      { repositories: ["practices"], permissions: { contents: "write", metadata: "read" } },
    ]);
  });

  it("throws InstallationUnavailableError with the installation ID on a 404", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 404 }));

    const kv = memoryKv();

    await expect(installationToken(createTestEnv(kv), 99)).rejects.toBeInstanceOf(
      InstallationUnavailableError,
    );
    await expect(installationToken(createTestEnv(kv), 99)).rejects.toMatchObject({
      installationId: 99,
    });
  });
});
