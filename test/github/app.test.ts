import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createAppJwt, InstallationUnavailableError, installationToken } from "@/github/app";
import { TEST_PRIVATE_KEY_PEM, TEST_PUBLIC_KEY_PEM } from "@test/helpers/app-key";

interface TestKv {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: PutOptions): Promise<void>;
  delete(key: string): Promise<void>;
}

interface PutOptions {
  expirationTtl?: number;
}

function createTestEnv(kv: TestKv, apiVersion?: string): Parameters<typeof installationToken>[0] {
  // SAFETY: the KV fixture implements every operation used by installationToken.
  return {
    OAUTH_KV: kv as Parameters<typeof installationToken>[0]["OAUTH_KV"],
    GITHUB_APP_ID: "1",
    GITHUB_APP_PRIVATE_KEY: TEST_PRIVATE_KEY_PEM,
    GITHUB_API_VERSION: apiVersion,
  };
}

function decode(part: string): Record<string, string | number> {
  // SAFETY: JWT header and payload are JSON objects created by createAppJwt.
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<
    string,
    string | number
  >;
}

function pemBytes(pem: string): ArrayBuffer {
  const bytes = Buffer.from(pem.replaceAll(/-----[^-]+-----|\s/gu, ""), "base64");
  const result = new ArrayBuffer(bytes.byteLength);

  new Uint8Array(result).set(bytes);

  return result;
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

    const key = await crypto.subtle.importKey(
      "spki",
      pemBytes(TEST_PUBLIC_KEY_PEM),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );

    const verified = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      Buffer.from(signature, "base64url"),
      new TextEncoder().encode(`${header}.${payload}`),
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

    const values = new Map<string, string>();

    const put = vi.fn((key: string, value: string, _options?: PutOptions) => {
      values.set(key, value);

      return Promise.resolve();
    });

    const kv: TestKv = {
      get: (key) => Promise.resolve(values.get(key) ?? null),
      put,
      delete: () => Promise.resolve(),
    };

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(
          JSON.stringify({ token: "installation-token", expires_at: "2030-01-01T00:00:00Z" }),
          { status: 201 },
        ),
      );

    const env = createTestEnv(kv, "2025-01-01");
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
    expect(headers.get("X-GitHub-Api-Version")).toBe("2025-01-01");
    // Without explicit permissions GitHub grants every App permission, contents:write included.
    expect(tokenRequestBody(init)).toEqual({
      permissions: { administration: "read", contents: "read", metadata: "read" },
    });
    expect(values.get("app:installation-token:42:read")).toBe("installation-token");
    expect(put).toHaveBeenCalledWith("app:installation-token:42:read", "installation-token", {
      expirationTtl: 3_300,
    });
  });

  it("ignores a token cached under the old all-permission key", async () => {
    const values = new Map([["app:installation-token:42", "all-permission-token"]]);

    const kv: TestKv = {
      get: (key) => Promise.resolve(values.get(key) ?? null),
      put: (key, value) => {
        values.set(key, value);

        return Promise.resolve();
      },
      delete: () => Promise.resolve(),
    };

    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ token: "read-token", expires_at: "2030-01-01T00:00:00Z" }), {
        status: 201,
      }),
    );

    await expect(installationToken(createTestEnv(kv), 42)).resolves.toBe("read-token");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("mints catalog write tokens for one repository on every write and never stores them", async () => {
    const put = vi.fn((_key: string, _value: string, _options?: PutOptions) => Promise.resolve());

    const kv: TestKv = {
      // A cached read token must not stand in for a write token.
      get: (key) =>
        Promise.resolve(key === "app:installation-token:1:read" ? "read-only-token" : null),
      put,
      delete: () => Promise.resolve(),
    };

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

    const kv: TestKv = {
      get: () => Promise.resolve(null),
      put: () => Promise.resolve(),
      delete: () => Promise.resolve(),
    };

    await expect(installationToken(createTestEnv(kv), 99)).rejects.toBeInstanceOf(
      InstallationUnavailableError,
    );
    await expect(installationToken(createTestEnv(kv), 99)).rejects.toMatchObject({
      installationId: 99,
    });
  });
});
