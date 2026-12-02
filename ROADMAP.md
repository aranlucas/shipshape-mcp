# Roadmap

## Now

- **Fix-next list on the dashboard:** see the ranked `maintenance_priorities` queue on the overview page, not only over MCP and `/app/api/priorities`.
- **Accepted exceptions:** mark one repository's failure as accepted, with a reason, and see it as accepted instead of failing or vanishing.

## Next

- **Draft fix pull requests:** open a draft PR that applies a practice's `files/` template to a failing repository, from the dashboard or MCP.
- **Refresh one repository over MCP:** let an agent re-check a repository after pushing a fix, then read the new result.
- **Result history:** see when a repository started or stopped failing a practice.

## Later

- **Weekly digest:** get an opt-in summary of new failures and fixes.
- **Ruleset-aware required checks:** `single-ci-workflow` reads required checks from rulesets, not only classic branch protection.

## Known bugs

- A failed catalog reload cancels the whole daily sweep (`src/scheduled.ts`).
- A committed save, delete or reset returns 500 if the follow-up catalog reload fails, inviting a duplicate commit (`src/api/routes.ts`).
- Every overview poll and MCP request re-runs the built-in requeue batch against D1 (`requeueIfBuiltInsChanged`).
- Never-evaluated cells are `unknown` in MCP and `practice_detail` counts, but `pending` in the dashboard.
- `appliesTo.languages` matches case-sensitively, unlike `owners`.
- `evaluation_runs` and `evaluation_jobs` are never pruned.
- Each unauthenticated `GET /app/login` writes KV state and may register an Auth client.
- Evaluator changes leave stale results unless `EVALUATOR_VERSION` is bumped by hand.
- The `hono@4` override pins 4.13.19, below the manifest's `^4.13.21`.
