---
name: verify
description: Verify shipshape-mcp by running the Worker locally, sending it signed GitHub webhooks and reading the evaluated practices through its MCP tools, then driving the dashboard on fixtures. Use before shipping a change to practices, evaluation, webhooks, queues, cron, MCP tools, auth or the dashboard; skip for docs-only or test-only changes.
---

# Verify shipshape-mcp

`pnpm check` covers the suites. This drives the whole pipeline: webhook, queue, evaluation, D1, MCP. `e2e/verify/` supplies fake credentials and stubs GitHub (one repository, `octo/demo`) and Auth's signing key. Nothing here reaches a real account.

Run everything from the repository root in one zsh shell, after `pnpm install`.

## Launch

```sh
EVIDENCE=${VERIFY_EVIDENCE:-$(mktemp -d)}; STATE=.cloudflare/verify; MCP=http://127.0.0.1:5310; UI=http://127.0.0.1:5200/app
export MCP_STORAGE_DIR=$EVIDENCE/inspector
DB=$(node -p "require('./package.json').config.d1DatabaseId")
ports() { lsof -nP -iTCP:5310 -iTCP:5200 -sTCP:LISTEN; }
worker() { exec node_modules/.bin/vite -c e2e/verify/vite.config.ts; }
dashboard() { exec node_modules/.bin/vite --config vite.ui.config.ts --host 127.0.0.1; }
up() { curl -sf -m 5 -o /dev/null --retry 40 --retry-delay 1 --retry-connrefused $1; }
launch() {
  ports && { echo "STOP: port in use"; return 1; }
  rm -rf $STATE
  pnpm exec cf workers types &&
    pnpm exec cf d1 migrations apply $DB --local --persist-to $STATE --dir migrations < /dev/null || return 1
  worker > $EVIDENCE/worker.log 2>&1 & WORKER_PID=$!
  dashboard > $EVIDENCE/dashboard.log 2>&1 & DASH_PID=$!
  up $MCP/ && up $UI/ && AUTH="Authorization: Bearer $(cat $STATE/owner-token)"
}
launch; echo "launch $?"
```

`launch 0` means both servers answer. If not, read the logs in `$EVIDENCE` and stop. Two runs cannot share a machine: the ports are fixed. Never stop a process you did not start.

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
for p in "5310 $WORKER_PID" "5200 $DASH_PID"; do set -- ${=p}; [ "$(lsof -nP -tiTCP:$1 -sTCP:LISTEN)" = "$2" ] && echo "$1 ours"; done
lsof -a -p $WORKER_PID -d cwd -Fn | grep -qxF "n$(pwd -P)" && echo "this checkout"
sql "SELECT 'tables ' || count(*) FROM sqlite_master WHERE type = 'table' AND name = 'evaluation_jobs'"
inspect --header "$AUTH" --method tools/list | jq -r '.result.tools[].name'
```

Expect `5310 ours`, `5200 ours`, `this checkout`, `["tables 1"]` and four tool names. Anything else: do not drive this instance. The tokens last an hour; relaunch for new ones.

## Drive

[features/README.md](features/README.md) lists each feature. Run the ones your change touches, and `practice-evaluation.md` first if you need results to read. Run all of them for a change to the Worker entry point, auth, D1 or `cloudflare.config.ts`.

## Evidence

Everything goes in `$EVIDENCE`, outside the repository. Keep the logs, each saved JSON response and each screenshot, and open the screenshots. Pair every action with the row, response or page it changed.

## Clean up

```sh
pw close
kill $WORKER_PID $DASH_PID; wait $WORKER_PID $DASH_PID
rm -rf $STATE
ports || echo "ports free"
ls -d $EVIDENCE && git status --short
```

Keep `$EVIDENCE`. The checkout must show only your own changes.

## Report

Give each command, its result and the evidence path. State that GitHub and Auth were stubbed and the dashboard used fixtures. Not covered: real sign-in, catalog writes, `portless`, and the deployed Worker. Saving a practice on the deployed dashboard commits to `aranlucas/practices` and needs the user's go-ahead.
