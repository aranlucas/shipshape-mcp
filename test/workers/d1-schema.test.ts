import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface SweepRow {
  pending: number;
}

describe("D1 schema", () => {
  it("starts with zero pending evaluations on a fresh database", async () => {
    const sweep = await env.DB.prepare("SELECT pending FROM sweep WHERE id = 1").first<SweepRow>();
    expect(sweep?.pending).toBe(0);
  });
});
