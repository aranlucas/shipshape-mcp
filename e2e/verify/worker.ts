// The real Worker with both external hosts stubbed: Auth's JWKS and the GitHub API.
// GitHub holds octo/demo and an empty practice catalog; paths without a fixture answer 502.
import { env } from "cloudflare:workers";
import { z } from "zod";
import { repository as demo } from "../../test/helpers/github-fixtures";
import type { JsonValue } from "../../test/helpers/json";

export { default } from "../../src/index";

const { VERIFY_JWKS, BETTER_AUTH_JWKS_URL } = z
  .object({ VERIFY_JWKS: z.string(), BETTER_AUTH_JWKS_URL: z.string() })
  .parse(env);

const sha = "b".repeat(40);

// The language makes the unpinned action below eligible for the MCP verification.
const repository = { ...demo, language: "TypeScript" };
const catalog = { ...demo, id: 43, name: "practices", full_name: "aranlucas/practices" };

// octo/demo's files. Its CI workflow deliberately uses an unpinned action.
const files = {
  "package.json": JSON.stringify({ name: "demo", packageManager: "pnpm@12.30.1" }),
  ".github/workflows/ci.yml":
    "on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v6\n",
};

const tree = Object.keys(files).map((path) => ({ path, type: "blob", mode: "100644", sha }));

const github = new Map<string, JsonValue>([
  ["/app/installations", [{ id: 1, account: { id: 6_351_530, login: "octo", type: "User" } }]],
  [
    "/app/installations/1/access_tokens",
    { token: "fixture", expires_at: new Date(Date.now() + 3_600_000).toISOString() },
  ],
  ["/installation/repositories", { total_count: 2, repositories: [repository, catalog] }],
  ["/repos/octo/demo", repository],
  ["/repos/octo/demo/commits/main", { sha }],
  ["/repos/octo/demo/branches/main", { name: "main", protected: false }],
  [`/repos/octo/demo/git/trees/${sha}`, { truncated: false, tree }],
  ["/repos/aranlucas/practices", catalog],
  ["/repos/aranlucas/practices/commits/main", { sha }],
  [`/repos/aranlucas/practices/git/trees/${sha}`, { truncated: false, tree: [] }],
]);

for (const [path, content] of Object.entries(files)) {
  github.set(`/repos/octo/demo/contents/${path}`, {
    type: "file",
    encoding: "base64",
    content: btoa(content),
    size: content.length,
  });
}

globalThis.fetch = (input, init) => {
  const { url, method } = new Request(input, init);
  const { hostname, pathname } = new URL(url);
  const body = hostname === "api.github.com" && github.get(decodeURIComponent(pathname));

  if (url === BETTER_AUTH_JWKS_URL) {
    return Promise.resolve(new Response(VERIFY_JWKS));
  }

  if (method === "GET" && url === "https://api.github.com/repos/octo/demo/vulnerability-alerts") {
    return Promise.resolve(new Response(null, { status: 204 }));
  }

  if (!body) {
    return Promise.resolve(
      Response.json({ message: `verify stub: no fixture for ${url}` }, { status: 502 }),
    );
  }

  // Octokit's pagination reads response.url, which is empty on a constructed Response.
  return Promise.resolve(Object.defineProperty(Response.json(body), "url", { value: url }));
};
