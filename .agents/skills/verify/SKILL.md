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
portless() { node_modules/.bin/portless "$@"; }
manifest() {
  print -rl -- "$$" "$RUN" "$EVIDENCE" "$PORTLESS_STATE_DIR" "$PORTLESS_PORT" "$PORTLESS_HTTPS" "$PORTLESS_SYNC_HOSTS" "$PROXY_PID" "$WORKER_PID" "$DASH_PID"
  zstat +inode . "$RUN" "$EVIDENCE" "$PORTLESS_STATE_DIR" "$RUN/.verify-run"
}
save_run() { STAMP=$(manifest) && print -r -- "$STAMP" > "$RUN/.verify-run"; }
same_run() {
  local now
  [[ -n "$RUN" && -n "$EVIDENCE" && -n "$STAMP" && -d "$RUN" && -d "$EVIDENCE" && -f "$RUN/.verify-run" &&
     ! -L "$RUN/.verify-run" && ! -L "$PORTLESS_STATE_DIR" && "$RUN" = "${RUN:A}" && "$EVIDENCE" = "${EVIDENCE:A}" ]] &&
    now=$(manifest) && [[ "$now" = "$STAMP" ]] && print -r -- "$STAMP" | cmp -s - "$RUN/.verify-run"
}
owned() {
  local parent files
  [[ "$1" = <1-> ]] || return 1
  parent=$(ps -p "$1" -o ppid=) && [[ "${parent// /}" = "$$" ]] &&
    files=$(lsof -a -p "$1" -d cwd,9 -Ffn) &&
    [[ "$files" = "p$1"$'\nfcwd\nn'"${PWD:A}"$'\nf9\nn'"$RUN/.verify-run" ]]
}
up() { curl -sf -m 20 -o /dev/null --retry 60 --retry-delay 1 --retry-all-errors "$1"; }
launch() {
  setopt localoptions pipefail
  STAMP= RUN= EVIDENCE= PROXY_PID=- WORKER_PID=- DASH_PID=- VERIFY_BROWSER= AUTH=
  zmodload zsh/stat && RUN=$(mktemp -d "${TMPDIR:-/tmp}/shipshape.XXXXXXXX") && [[ -n "$RUN" && -d "$RUN" && ! -L "$RUN" ]] || return 1
  RUN=${RUN:A}
  EVIDENCE=${VERIFY_EVIDENCE:-$(mktemp -d "${TMPDIR:-/tmp}/shipshape.XXXXXXXX")} || return 1
  [[ -n "$EVIDENCE" && ! -L "$EVIDENCE" ]] && mkdir -p -- "$EVIDENCE" || return 1
  EVIDENCE=${EVIDENCE:A}
  [[ "$RUN/" != "${PWD:A}/"* && "$EVIDENCE/" != "$RUN/"* && "$EVIDENCE/" != "${PWD:A}/"* ]] || return 1
  export PORTLESS_STATE_DIR="$RUN/portless" PORTLESS_HTTPS=0 PORTLESS_SYNC_HOSTS=0 VERIFY_STATE="$RUN/state"
  export CLOUDFLARE_DEV_REGISTRY_PATH="$RUN/registry" MCP_STORAGE_DIR="$EVIDENCE/inspector" PORTLESS_PORT
  PORTLESS_PORT=$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})') &&
    [[ "$PORTLESS_PORT" = <1-65535> ]] && mkdir "$PORTLESS_STATE_DIR" && touch "$RUN/.verify-run" && save_run || return 1
  print -r -- "RUN=$RUN EVIDENCE=$EVIDENCE"
  DB=$(node -p "require('./package.json').config.d1DatabaseId") &&
    MCP=$(portless get verify.shipshape-mcp --no-worktree) && UI=$(portless get ui.verify.shipshape-mcp --no-worktree)/app &&
    pnpm exec cf workers types &&
    pnpm exec cf d1 migrations apply "$DB" --local --persist-to "$VERIFY_STATE" --dir migrations < /dev/null || return 1
  node_modules/.bin/portless proxy start --foreground -p "$PORTLESS_PORT" 9< "$RUN/.verify-run" > "$EVIDENCE/proxy.log" 2>&1 < /dev/null &
  PROXY_PID=$! ; save_run || return 1
  repeat 60; do [[ -s "$PORTLESS_STATE_DIR/proxy.pid" ]] && break; sleep .2; done
  owned "$PROXY_PID" && proxy_ok || return 1
  node_modules/.bin/portless run --no-worktree --name verify.shipshape-mcp vite -c e2e/verify/vite.config.ts 9< "$RUN/.verify-run" > "$EVIDENCE/worker.log" 2>&1 < /dev/null &
  WORKER_PID=$! ; save_run && up "$MCP/" && AUTH="Authorization: Bearer $(cat "$VERIFY_STATE/owner-token")" || return 1
  owned "$PROXY_PID" && proxy_ok || return 1
  node_modules/.bin/portless run --no-worktree --name ui.verify.shipshape-mcp vite --config vite.ui.config.ts 9< "$RUN/.verify-run" > "$EVIDENCE/dashboard.log" 2>&1 < /dev/null &
  DASH_PID=$! ; save_run && up "$UI/"
}
proxy_ok() {
  [[ -f "$PORTLESS_STATE_DIR/proxy.pid" && ! -L "$PORTLESS_STATE_DIR/proxy.pid" ]] &&
    portless doctor > "$EVIDENCE/portless.txt" && grep -q "PID file points to the responding proxy process: $PROXY_PID$" "$EVIDENCE/portless.txt"
}
launch && echo "launch 0"
```

`launch 0` means both servers answer. If not, read the logs in `$EVIDENCE`, clean up and stop. Keep this shell open. Each Portless job inherits the marker on descriptor 9. Stop the jobs before launching again.

## Helpers

```sh
inspect() { npx -y @modelcontextprotocol/inspector@2.20.0 --cli --server-url "$MCP/mcp" --stored-auth-only --format json "$@"; }
sql() { jq -n --arg sql "$1" '{sql:$sql}' | curl -sf -m 10 "$MCP/cdn-cgi/local/explorer/api/d1/database/$DB/raw" -H 'Content-Type: application/json' --data @- | jq -c '.result[0].results.rows[]'; }
pw() {
  same_run || return 1
  if [[ "$1" = open ]]; then VERIFY_BROWSER="shipshape-${RUN:t}"; fi
  [[ "$VERIFY_BROWSER" = "shipshape-${RUN:t}" ]] && (cd "$EVIDENCE" && npx -y @playwright/cli@0.1.27 -s="$VERIFY_BROWSER" "$@")
}
see() { pw --raw run-code "async page => { await page.$1.first().waitFor({ timeout: 10000 }); return 'visible'; }"; }
```

`sql` reads the local D1 database. `see` waits for a Playwright locator; the dashboard loads its data after the page, so wait before you act.

## Doctor

```sh
route() { portless list --json | jq -e --arg h "$1.localhost" --argjson p "$2" 'any(.routes[]; .hostname == $h and .pid == $p)' > /dev/null && echo "$1 ours"; }
doctor() {
  setopt localoptions pipefail
  same_run && owned "$PROXY_PID" && owned "$WORKER_PID" && owned "$DASH_PID" &&
    proxy_ok && echo "proxy ours" && route verify.shipshape-mcp "$WORKER_PID" && route ui.verify.shipshape-mcp "$DASH_PID" &&
    echo "this checkout" && sql "SELECT 'tables ' || count(*) FROM sqlite_master WHERE type = 'table' AND name = 'evaluation_jobs'" | grep -Fx '["tables 1"]' &&
    inspect --header "$AUTH" --method tools/list | jq -er '.result.tools | select(length == 4) | .[].name'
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
free_proxy() {
  node -e 'require("net").createServer().listen(+process.argv[1],"127.0.0.1",function(){this.close()})' "$PORTLESS_PORT"
}
clean_up() {
  setopt localoptions pipefail
  local pid seen dirs file="$PORTLESS_STATE_DIR/proxy.pid"
  same_run || return 1
  for pid in "$$" "$PPID"; do
    seen=$(ps -p "$pid" -o pid=) && [[ "${seen// /}" = "$pid" ]] &&
      dirs=$(lsof -a -p "$pid" -d cwd -Fp) && [[ "$dirs" = "p$pid"$'\nfcwd' ]] || return 1
  done
  [[ ! -L "$file" && ( ! -e "$file" || ( -f "$file" && "$(<"$file")" = "$PROXY_PID" ) ) ]] || return 1
  for pid in "$DASH_PID" "$WORKER_PID" "$PROXY_PID"; do
    if [[ "$pid" != - ]] && kill -0 "$pid" 2>/dev/null; then owned "$pid" || return 1; fi
  done
  if [[ "$PROXY_PID" != - ]] && kill -0 "$PROXY_PID" 2>/dev/null; then
    proxy_ok || return 1
  else
    free_proxy || return 1
  fi
  portless list --json | jq -e '(.routes | type) == "array"' > /dev/null || return 1
  if [[ -n "$VERIFY_BROWSER" ]]; then pw close || return 1; VERIFY_BROWSER=; fi
  for pid in "$DASH_PID" "$WORKER_PID" "$PROXY_PID"; do
    [[ "$pid" != - ]] && kill -0 "$pid" 2>/dev/null || continue
    same_run && owned "$pid" && kill "$pid" || return 1
    wait "$pid" || true
    if kill -0 "$pid" 2>/dev/null; then return 1; fi
  done
  same_run && free_proxy && portless list --json | jq -e '.routes == []' &&
    rm -rf "${RUN:?}" && ls -d "$EVIDENCE" && git status --short
}
clean_up
```

A failed check leaves the run for inspection. Keep `$EVIDENCE`. The checkout must show only your own changes.

## Report

Give each command, its result and the evidence path. State that GitHub and Auth were stubbed and the dashboard used fixtures. Not covered: real sign-in, catalog writes and the deployed Worker. Saving a practice on the deployed dashboard commits to `aranlucas/practices` and needs the user's go-ahead.
