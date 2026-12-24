---
name: verify
description: Verify shipshape-mcp by running the Worker locally, sending it signed GitHub webhooks and reading the evaluated practices through its MCP tools, then driving the dashboard on fixtures. Use before shipping a change to practices, evaluation, webhooks, queues, MCP tools, auth or the dashboard; skip for docs-only or test-only changes.
---

# Verify shipshape-mcp

`pnpm check` covers the suites. This drives the whole pipeline: webhook, queue, evaluation, D1, MCP. `e2e/verify/` supplies fake credentials and stubs GitHub (one repository, `octo/demo`) and Auth's signing key. Run everything from the repository root in one shell.

## Launch

Ports 5310 and 5200 must be free; two runs cannot share them.

```sh
OUT=$(mktemp -d); STATE=.cloudflare/verify; rm -rf $STATE
pnpm exec cf workers types
pnpm exec cf d1 migrations apply $(node -p "require('./package.json').config.d1DatabaseId") --local --persist-to $STATE --dir migrations
pnpm exec vite -c e2e/verify/vite.config.ts > $OUT/vite.log 2>&1 & VITE=$!
curl -s --retry 40 --retry-delay 1 --retry-connrefused http://127.0.0.1:5310/.well-known/oauth-protected-resource/mcp
AUTH="Authorization: Bearer $(cat $STATE/owner-token)"
inspect() { npx -y @modelcontextprotocol/inspector@2.20.0 --cli --server-url http://127.0.0.1:5310/mcp --stored-auth-only --format json "$@"; }
hook() { curl -s -o /dev/null -w '%{http_code}\n' -H "X-GitHub-Event: $1" -H "X-GitHub-Delivery: $2" -H "X-Hub-Signature-256: sha256=$(printf %s "$3" | openssl dgst -sha256 -hmac "${4:-verify-only-webhook-secret}" -r | cut -d' ' -f1)" --data-binary "$3" http://127.0.0.1:5310/github/webhook; }
evaluated() { grep -c 'QUEUE shipshape-evaluations 1/1' $OUT/vite.log; }
evaluations() { for _ in {1..60}; do [ "$(evaluated)" -ge $1 ] && return; sleep 1; done; return 1; }
```

Ready when the metadata names `http://127.0.0.1:5310/mcp`. Each start signs new tokens, valid for an hour.

## Drive the pipeline

```sh
INSTALL='{"installation":{"id":1,"account":{"id":6351530}}}'
hook installation d0 "$INSTALL" wrong-secret
hook installation d1 "$INSTALL"
evaluations 2
inspect --method tools/list
inspect --header "Authorization: Bearer $(cat $STATE/stranger-token)" --method tools/list
inspect --header "$AUTH" --method tools/list --strict
inspect --header "$AUTH" --method tools/call --tool-name maintenance_priorities --tool-arg limit=1
inspect --header "$AUTH" --method tools/call --tool-name repo_practices --tool-arg owner=octo repo=demo > $OUT/demo.json
jq -r '.result.structuredContent.practices[] | "\(.result.state) \(.practice.id)"' $OUT/demo.json
inspect --header "$AUTH" --method tools/call --tool-name repo_practices --tool-arg owner=octo repo=nope
inspect --header "$AUTH" --method tools/call --tool-name maintenance_priorities --tool-arg limit=0
```

Expect 401 then 202; `evaluations` returning 0 within a minute (a timeout means the queue failed, see `$OUT/vite.log`); exit **3** without a token, and again with `Forbidden` for the stranger; exit **0** for the listing. `squash-only-merges` ranks first with `allow_merge_commit` as evidence. `octo/demo` fails `pinned-actions` and is `unknown` for `allow-auto-merge`, because the stub withholds that setting: evidence GitHub does not give must never read as `pass`. The last two calls exit **5**.

To test a practice you changed, edit `files` or `repository` in `e2e/verify/worker.ts` so one run passes and the next fails, then send a push with a new delivery ID.

Then try to break ingestion. All three return 202 and none may evaluate anything, so the two counts must match: a repeated delivery, a push to another branch, and an account outside the allowlist. The last push must evaluate.

```sh
sleep 5; BEFORE=$(evaluated)
push() { printf '{"ref":"%s","repository":{"full_name":"octo/demo","default_branch":"main","owner":{"id":%s}},"installation":{"id":1}}' $1 $2; }
hook installation d1 "$INSTALL"
hook push d2 "$(push refs/heads/topic 6351530)"
hook push d3 "$(push refs/heads/main 999)"
sleep 5; echo "$BEFORE $(evaluated)"
hook push d4 "$(push refs/heads/main 6351530)"
evaluations $((BEFORE + 1))
```

## Drive the dashboard

The Worker's own `/app` sends the browser to the real Auth service, so drive the fixture server instead.

```sh
pnpm ui:dev --host 127.0.0.1 > $OUT/ui.log 2>&1 & UI=$!
curl -s -o /dev/null --retry 20 --retry-delay 1 --retry-connrefused http://127.0.0.1:5200/app/
pw() { (cd $OUT && npx -y @playwright/cli@latest -s=shipshape "$@"); }
pw open http://127.0.0.1:5200/app/
pw click "#fix-next li:first-child a"
pw eval "location.pathname + ' ' + document.querySelector('h1').textContent"
pw screenshot --filename=practice.png
pw goto http://127.0.0.1:5200/app/practices/no-such-practice
pw find "Practice not found"
pw console
```

Look at `$OUT/practice.png`. For editor changes, use `/app/practices/new`: save invalid YAML, reload an unsaved draft, delete a practice.

## Clean up

```sh
pw close; kill $VITE $UI; rm -rf $STATE
```

## Report

Give each command, its exit code and the output that proves the change. If launch failed, quote `$OUT/vite.log`. State that GitHub and Auth were stubbed and the dashboard used fixtures; dashboard sign-in, catalog writes and the deployed Worker stay unverified. Saving a practice on the deployed dashboard commits to `aranlucas/practices` and needs the user's go-ahead.
