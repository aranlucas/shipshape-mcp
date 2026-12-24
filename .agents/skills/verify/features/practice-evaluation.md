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
runs() { sql "SELECT count(*) FROM evaluation_runs"; }
first_pass() { for _ in {1..60}; do [ "$(sql "SELECT count(*) FROM evaluation_jobs WHERE practice_id IS NULL AND status = 'completed'")" = "[$1]" ] && return; sleep 1; done; return 1; }
INSTALL='{"installation":{"id":1,"account":{"id":6351530}}}'
```

| User action | Command | Observable result |
| --- | --- | --- |
| Someone forges a webhook | `hook installation d0 "$INSTALL" wrong-secret; runs` | `401`, `[0]` |
| Install the App | `hook installation d1 "$INSTALL"; first_pass 2; echo $?` | `202`, then `0` |
| See what was stored | `sql "SELECT state, count(*) FROM results WHERE repo_full_name = 'octo/demo' GROUP BY state"` | rows for `fail`, `pass` and `unknown` |
| GitHub repeats a delivery | `hook installation d1 "$INSTALL"` | `202` |
| Push to another branch | `hook push d2 "$(push refs/heads/topic 6351530)"` | `202` |
| Push from an account outside the allowlist | `hook push d3 "$(push refs/heads/main 999)"` | `202` |
| Check that none of those three ran | `sleep 5; runs` | `[1]` |
| Push to the default branch | `hook push d4 "$(push refs/heads/main 6351530)"; first_pass 3; echo $?` | `202`, then `0` |
| The minute passes | `cron '* * * * *'; runs` | `ok`, `[2]` |
| The daily sweep starts | `cron '0 13 * * *'; first_pass 5; echo $?` | `ok`, then `0` |
| Review all runs | `sql "SELECT reason, count(*) FROM evaluation_runs GROUP BY reason"` | `installation` 1, `push` 1, `sweep` 1 |

To test a practice you changed, edit `files` or `repository` in `e2e/verify/worker.ts` so one run passes and the next fails. Vite reloads the Worker. Send a default-branch push with a new delivery ID each time, then restore the file.

## Gotchas

- Every ignored webhook still answers `202`. Only the run count tells them apart.
- An `unknown` result is retried later as a job with a `practice_id`, so total job counts and the queue lines in `worker.log` keep growing. `first_pass` counts only whole-repository jobs.
- A timeout in `first_pass` means the queue failed. Read `$EVIDENCE/worker.log`.
