import { afterEach, describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import { runCheck } from "@/practices/checks";
import { readPublicWorkflows } from "@/practices/public-workflow-snapshot";
import { pinnedWorkflowUrl } from "@/practices/reusable-workflow";
import { CheckSchema } from "@/practices/schema";
import { makeSnapshot } from "@test/helpers/snapshot";

const sha = "f".repeat(40);
const path = ".github/workflows/ci.yml";
const ref = "octo/template/" + path + "@" + sha;
const called = "on: workflow_call\njobs:\n  unit:\n    steps:\n      - run: pnpm test\n";

function caller(references = [ref]) {
  const source = stringify({
    on: { pull_request: { types: ["opened", "synchronize", "reopened", "ready_for_review"] } },
    concurrency: { group: "test-${{ github.ref }}", "cancel-in-progress": true },
    jobs: Object.fromEntries(
      references.map((uses, index) => [
        "run" + index,
        { uses, if: "github.event.pull_request.draft != true" },
      ]),
    ),
  });

  return makeSnapshot({ paths: [path], files: { [path]: source } });
}

afterEach(() => vi.restoreAllMocks());

describe("reusable workflow evidence", () => {
  it.each([
    "octo/template/.github/workflows/ci.yml@main",
    "octo/template/.github/workflows/ci.yml@abc123",
    ref + "\n",
    ref + "#fragment",
    ref + "?ref=main",
    "https://example.org/" + ref,
    "./" + ref,
    "../template/" + path + "@" + sha,
    ref.replace("/ci.yml", "/dir/test.yml"),
    ref.replace("ci.yml", "%2e%2e/a.yml"),
    ref.replace("ci.yml", "ci.js"),
    ref.replace("octo", "user@evil"),
    ref.replace("octo", "K"),
    ref.replace(".github", ".GITHUB"),
  ])("does not resolve a mutable, external or malformed target: %s", (use) => {
    expect(pinnedWorkflowUrl(use)).toBeUndefined();
  });

  it("limits reads to public references and the shared file budget", async () => {
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(() => Promise.resolve(new Response(called)));

    const snapshot = caller(Array.from({ length: 6 }, (_, i) => ref.replace("octo", "octo" + i)));
    expect((await readPublicWorkflows(snapshot, 0, 512)).size).toBe(0);
    expect((await readPublicWorkflows(snapshot, 2, 512)).size).toBe(2);
    expect((await readPublicWorkflows(snapshot, 60, 512)).size).toBe(4);
    expect(request).toHaveBeenCalledTimes(6);
    snapshot.tree = null;
    expect((await readPublicWorkflows(snapshot, 2, 512)).size).toBe(0);
    expect(request).toHaveBeenCalledTimes(6);
  });

  it.each([
    ["missing", 404, called],
    ["oversize", 200, called + "# " + "α".repeat(300)],
    ["redirect", 302, called],
    ["bad YAML", 200, "on: ["],
    ["invalid", 200, "null"],
  ] as const)("retains uncertainty for a %s response", async (_label, status, body) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body, { status }));
    const snapshot = caller();
    snapshot.publicWorkflows = await readPublicWorkflows(snapshot, 2, 512);
    expect(snapshot.publicWorkflows.size).toBe(0);

    for (const type of ["pr-workflow-efficiency", "cloudflare-cf-cli"]) {
      expect(runCheck(CheckSchema.parse({ type }), snapshot, {}).state).toBe("unknown");
    }
  });

  it.each([
    [called, "pass", "pass"],
    [called.replace("run: pnpm test", "name: Missing step"), "unknown", "unknown"],
    [called.replace("run: pnpm test", "run: false"), "unknown", "unknown"],
    [called.replace("run: pnpm test", "uses: cloudflare/wrangler-action@v4"), "pass", "fail"],
    [called + "concurrency: ${{ github.workflow }}\n", "unknown", "pass"],
    [called.replace("pnpm test", "pnpm exec wrangler deploy"), "pass", "fail"],
    [called.replace("workflow_call", "push"), "unknown", "unknown"],
    ["on: workflow_call\njobs:\n  nested:\n    uses: " + ref, "unknown", "unknown"],
  ])(
    "checks the called workflow once without following nested calls",
    async (source, efficiency, wrangler) => {
      const request = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(source));
      const snapshot = caller();
      snapshot.publicWorkflows = await readPublicWorkflows(snapshot, 2, 512);
      expect(
        runCheck(CheckSchema.parse({ type: "pr-workflow-efficiency" }), snapshot, {}).state,
      ).toBe(efficiency);
      expect(runCheck(CheckSchema.parse({ type: "cloudflare-cf-cli" }), snapshot, {}).state).toBe(
        wrangler,
      );
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it("never accepts a partial decode or a failed request as evidence", async () => {
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new Error("request timed out"))
      .mockResolvedValueOnce(new Response(new Uint8Array([255, 254])));

    const snapshot = caller();

    expect((await readPublicWorkflows(snapshot, 2, 512)).size).toBe(0);
    expect((await readPublicWorkflows(snapshot, 2, 512)).size).toBe(0);
    expect(request).toHaveBeenCalledTimes(2);
  });
});
