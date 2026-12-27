import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyWebhookSignature } from "@/github/webhook";

describe("verifyWebhookSignature", () => {
  it("accepts valid sha256 signatures and rejects malformed ones", async () => {
    const body = "hello";

    const sig = createHmac("sha256", "secret").update(body).digest("hex");

    await expect(verifyWebhookSignature("secret", body, `sha256=${sig}`)).resolves.toBe(true);
    await expect(verifyWebhookSignature("wrong", body, `sha256=${sig}`)).resolves.toBe(false);
    await expect(verifyWebhookSignature("secret", body, null)).resolves.toBe(false);
    await expect(verifyWebhookSignature("secret", body, `sha1=${sig}`)).resolves.toBe(false);
    await expect(verifyWebhookSignature("secret", body, "sha256=00")).resolves.toBe(false);
  });
});
