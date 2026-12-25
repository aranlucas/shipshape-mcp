---
name: verify
description: Verify shipshape-mcp by running the Worker locally, sending it signed GitHub webhooks and reading the evaluated practices through its MCP tools, then driving the dashboard on fixtures. Use before shipping a change to practices, evaluation, webhooks, queues, cron, MCP tools, auth or the dashboard; skip for docs-only or test-only changes.
---

# Verify shipshape-mcp

`pnpm check` covers the suites. This drives the whole pipeline: webhook, queue, evaluation, D1, MCP. `e2e/verify/` supplies fake credentials and stubs GitHub (one repository, `octo/demo`) and Auth's signing key. Nothing here reaches a real account.

Run everything from the repository root in one zsh shell, after `pnpm install`.

## Launch

Each run has its own state folder, portless proxy, names, token audience and Worker registry, so two runs can share a machine. Give each its own checkout: the dashboard's Vite cache is in `node_modules`. Set all four `PORTLESS_*` variables, or this uses the proxy of the person whose machine it is. Set the registry too: the cron step finds the Worker by name, and in the shared registry that can be another run or a `pnpm dev` server with real credentials.

```sh
RUN=$(mktemp -d) && : > "$RUN/.verify-run" || RUN=; EVIDENCE=${VERIFY_EVIDENCE:-$(mktemp -d)}; mkdir -p $EVIDENCE; echo "evidence: $EVIDENCE"
export PORTLESS_STATE_DIR=$RUN/portless PORTLESS_HTTPS=0 PORTLESS_SYNC_HOSTS=0 VERIFY_STATE=$RUN/state MCP_STORAGE_DIR=$EVIDENCE/inspector
export CLOUDFLARE_DEV_REGISTRY_PATH=$RUN/registry
export PORTLESS_PORT=$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
DB=$(node -p "require('./package.json').config.d1DatabaseId")
portless() { node_modules/.bin/portless "$@"; }
MCP=$(portless get verify.shipshape-mcp --no-worktree); UI=$(portless get ui.verify.shipshape-mcp --no-worktree)/app
worker() { exec node_modules/.bin/portless run --no-worktree --name verify.shipshape-mcp vite -c e2e/verify/vite.config.ts; }
dashboard() { exec node_modules/.bin/portless run --no-worktree --name ui.verify.shipshape-mcp vite --config vite.ui.config.ts; }
up() { curl -sf -m 20 -o /dev/null --retry 60 --retry-delay 1 --retry-all-errors $1; }
launch() {
  pnpm exec cf workers types &&
    pnpm exec cf d1 migrations apply $DB --local --persist-to $VERIFY_STATE --dir migrations < /dev/null || return 1
  worker > $EVIDENCE/worker.log 2>&1 < /dev/null & WORKER_PID=$!
  up $MCP/ && AUTH="Authorization: Bearer $(cat $VERIFY_STATE/owner-token)" || return 1
  dashboard > $EVIDENCE/dashboard.log 2>&1 < /dev/null & DASH_PID=$!
  up $UI/
}
launch; echo "launch $?"
```

`launch 0` means both servers answer. If not, read the logs in `$EVIDENCE`, clean up and stop. The first server starts the proxy, so the second one waits for it.

## Helpers

```sh
inspect() { npx -y @modelcontextprotocol/inspector@2.20.0 --cli --server-url $MCP/mcp --stored-auth-only --format json "$@"; }
sql() { jq -n --arg sql "$1" '{sql:$sql}' | curl -s $MCP/cdn-cgi/local/explorer/api/d1/database/$DB/raw -H 'Content-Type: application/json' --data @- | jq -c '.result[0].results.rows[]'; }
pw() { (cd $EVIDENCE && npx -y @playwright/cli@0.1.27 -s=shipshape-$WORKER_PID "$@"); }
see() { pw --raw run-code "async page => { await page.$1.first().waitFor({ timeout: 10000 }); return 'visible'; }"; }
```

`sql` reads the local D1 database. `see` waits for a Playwright locator; the dashboard loads its data after the page, so wait before you act.

## Doctor

```sh
route() { portless list --json | jq -e --arg h $1.localhost --argjson p $2 'any(.routes[]; .hostname == $h and .pid == $p)' > /dev/null && echo "$1 ours" || echo "FAIL: route $1"; }
doctor() {
  portless doctor > $EVIDENCE/portless.txt && echo "proxy ours" || echo "FAIL: proxy, read $EVIDENCE/portless.txt"
  route verify.shipshape-mcp $WORKER_PID; route ui.verify.shipshape-mcp $DASH_PID
  lsof -a -p $WORKER_PID -d cwd -Fn | grep -qxF "n$(pwd -P)" && echo "this checkout" || echo "FAIL: another checkout"
  sql "SELECT 'tables ' || count(*) FROM sqlite_master WHERE type = 'table' AND name = 'evaluation_jobs'"
  inspect --header "$AUTH" --method tools/list | jq -r '.result.tools[].name'
}
doctor
```

Expect `proxy ours`, two names that are `ours`, `this checkout`, `["tables 1"]` and four tool names. Anything else: do not drive this instance. If the proxy fails, another process has the port: clean up and launch again. Vite serves both apps from the working tree, so no build can be out of date. The tokens last an hour; relaunch for new ones.

## Drive

[features/README.md](features/README.md) lists each feature. Run the ones your change touches, and `practice-evaluation.md` first if you need results to read. Run all of them for a change to the Worker entry point, auth, D1 or `cloudflare.config.ts`.

## Evidence

Everything goes in `$EVIDENCE`, outside the repository. Keep the logs, each saved JSON response and each screenshot, and open the screenshots. Pair every action with the row, response or page it changed.

## Clean up

```sh
pw close
kill $DASH_PID; wait $DASH_PID   # one at a time: servers that stop together can leave a route entry behind
kill $WORKER_PID; wait $WORKER_PID
portless list --json   # expect no routes
[ -s "$PORTLESS_STATE_DIR/proxy.pid" ] && portless proxy stop
[ -f "${RUN:?}/.verify-run" ] && rm -rf "$RUN"
ls -d $EVIDENCE && git status --short
```

Keep `$EVIDENCE`. The checkout must show only your own changes.

## Report

Give each command, its result and the evidence path. State that GitHub and Auth were stubbed and the dashboard used fixtures. Not covered: real sign-in, catalog writes and the deployed Worker. Saving a practice on the deployed dashboard commits to `aranlucas/practices` and needs the user's go-ahead.
