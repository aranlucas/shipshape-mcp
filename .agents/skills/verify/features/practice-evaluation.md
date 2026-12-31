# Practice evaluation

Shipshape checks every tracked repository against the practice catalog when GitHub sends a webhook and once a day. Each check becomes a run with one job per repository, and the results land in D1.

## Sub-features

- Signed webhook intake, with deduplication by delivery ID.
- Installation events evaluate every repository; pushes evaluate one, on its default branch only.
- An allowlist of installation accounts.
- The daily sweep, and a job recovery pass every minute.

## How to get to it (user POV)

Install the GitHub App, or push to the default branch of a tracked repository. Nothing else is needed.

## Driving it with curl

Preconditions: a fresh launch and a passing Doctor.

```sh
hook() { curl -s -o /dev/null -w '%{http_code}\n' -H "X-GitHub-Event: $1" -H "X-GitHub-Delivery: $2" -H "X-Hub-Signature-256: sha256=$(printf %s "$3" | openssl dgst -sha256 -hmac "${4:-verify-only-webhook-secret}" -r | cut -d' ' -f1)" --data-binary "$3" $MCP/github/webhook; }
push() { printf '{"ref":"%s","repository":{"full_name":"octo/demo","default_branch":"main","owner":{"id":%s}},"installation":{"id":1}}' $1 $2; }
cron() { curl -s "$MCP/cdn-cgi/local/explorer/api/local/scheduled?worker=shipshape-mcp" -H 'Content-Type: application/json' --data "{\"cron\":\"$1\"}" | jq -r .result.outcome; }
runs() { sql "SELECT count(*) FROM evaluation_runs WHERE reason IN ('installation', 'push', 'sweep')"; }
latest_run() { sql "SELECT COALESCE(MAX(sequence), 0) FROM evaluation_runs" | jq -er '.[0]'; }
first_pass() {
  local reason="$1" expected="$2" after="$3" completed
  [[ "$reason" = (installation|push|sweep) && "$expected" = <1-> && "$after" = <0-> ]] || return 1
  for _ in {1..60}; do
    completed=$(sql "SELECT count(*) FROM evaluation_jobs WHERE practice_id IS NULL AND status = 'completed'
      AND run_id = (SELECT id FROM evaluation_runs WHERE sequence > $after AND reason = '$reason' ORDER BY sequence DESC LIMIT 1)") || return 1
    [[ "$completed" = "[$expected]" ]] && return 0
    sleep 1
  done
  return 1
}
INSTALL='{"installation":{"id":1,"account":{"id":6351530}}}'
```

| User action | Command | Observable result |
| --- | --- | --- |
| Someone forges a webhook | `hook installation d0 "$INSTALL" wrong-secret; runs` | `401`, `[0]` |
| Install the App | `before=$(latest_run); hook installation d1 "$INSTALL"; first_pass installation 2 "$before"; echo $?` | `202`, then `0` |
| See what was stored | `sql "SELECT state, count(*) FROM results WHERE repo_full_name = 'octo/demo' GROUP BY state"` | rows for `fail`, `pass` and `unknown` |
| GitHub repeats a delivery | `hook installation d1 "$INSTALL"` | `202` |
| Push to another branch | `hook push d2 "$(push refs/heads/topic 6351530)"` | `202` |
| Push from an account outside the allowlist | `hook push d3 "$(push refs/heads/main 999)"` | `202` |
| Check that none of those three ran | `sleep 5; runs` | `[1]` |
| Push to the default branch | `before=$(latest_run); hook push d4 "$(push refs/heads/main 6351530)"; first_pass push 1 "$before"; echo $?` | `202`, then `0` |
| The minute passes | `cron '* * * * *'; runs` | `ok`, `[2]` |
| The daily sweep starts | `before=$(latest_run); cron '0 13 * * *'; first_pass sweep 2 "$before"; echo $?` | `ok`, then `0` |
| Review the three event types | `sql "SELECT reason, count(*) FROM evaluation_runs WHERE reason IN ('installation', 'push', 'sweep') GROUP BY reason"` | `installation` 1, `push` 1, `sweep` 1 |

When changing a practice, edit the fixture files in `e2e/verify/worker.ts` and give `sha` a fresh 40-character hex value for each revision. This avoids reusing an earlier file snapshot. Let Vite reload, then repeat the default-branch push above with a fresh delivery ID and a new `before` value. Confirm that `repo_practices` returns the expected `headSha` and result for each revision. Restore the fixture when finished.

## Gotchas

- Ignored webhooks also answer `202`. Compare the event counts before and after.
- Opening MCP or running maintenance can enqueue a separate `catalog` refresh. An `unknown` result can also create a retry with a `practice_id`. The helpers count only the requested event and its whole-repository jobs.
- For a timeout, inspect `$EVIDENCE/worker.log` and the latest job states. A newer evaluation can supersede an earlier job.
