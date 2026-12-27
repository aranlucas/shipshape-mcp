import { healthResponse, landingHandler } from "@/landing";
import { describe, expect, it } from "vitest";

describe("public landing handlers", () => {
  it("serves a static, script-free landing page", async () => {
    const response = landingHandler(new Request("https://shipshape.example/"));
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/html");
    expect(response.headers.get("Content-Security-Policy")).toBe(
      "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; img-src 'self'",
    );
    expect(body).toContain('rel="icon" href="/app/assets/shipshape.svg"');
    expect(body).toContain('rel="apple-touch-icon" href="/app/assets/apple-touch-icon.png"');
    expect(body).not.toContain("<script");
    expect(body).toContain(
      "Shipshape checks Lucas's engineering practices across his repositories.",
    );
    expect(body).toContain('<a href="/app">Sign in with GitHub</a>');
  });

  it("serves the same-origin stylesheet with an explicit content type", async () => {
    const response = landingHandler(new Request("https://shipshape.example/assets/shipshape.css"));

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/css");
    expect(response.headers.get("Cache-Control")).toContain("max-age=86400");
    expect(await response.text()).toContain("--paper");
  });

  it("serves health and privacy endpoints", async () => {
    const health = healthResponse();
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });

    const privacy = landingHandler(new Request("https://shipshape.example/privacy"));
    expect(privacy.status).toBe(200);
    expect(await privacy.text()).toContain("Privacy");
    expect(privacy.headers.get("X-Frame-Options")).toBe("DENY");
    expect(privacy.headers.get("Content-Security-Policy")).toBe(
      "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; img-src 'self'",
    );
  });

  it("returns a hardened 404 and rejects non-GET landing requests", () => {
    const missing = landingHandler(new Request("https://shipshape.example/nope"));

    expect(missing.status).toBe(404);
    expect(missing.headers.get("X-Content-Type-Options")).toBe("nosniff");

    const post = landingHandler(new Request("https://shipshape.example/", { method: "POST" }));

    expect(post.status).toBe(405);
    expect(post.headers.get("Allow")).toBe("GET");
  });
});
