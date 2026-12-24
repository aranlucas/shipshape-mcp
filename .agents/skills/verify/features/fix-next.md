# Fix next overview

The dashboard opens on a count of repositories that follow every practice and a "Fix next" list, ranked by how many repositories each fix would help.

## Sub-features

- Ranked fixes that link to their practice.
- A page for each practice, with the repositories behind on it.
- A clear message for a practice that does not exist.

## How to get to it (user POV)

Sign in and open `/app/`. The list is at the top of the page.

## Driving it with playwright-cli

Preconditions: the dashboard passes Doctor. Then run `pw open $UI/`.

| User action | Command | Observable result |
| --- | --- | --- |
| Open the overview | `see "getByRole('heading', { name: 'Fix next' })"` | `visible` |
| Open the first fix | `pw click "#fix-next li:first-child a"` | no `### Error` |
| Read its page | `see "getByRole('heading', { level: 1, name: 'Prevent wasted GitHub Actions runs' })"; pw --raw eval "location.pathname"` | `visible`, `/app/practices/pr-workflow-efficiency` |
| Keep a picture | `pw screenshot --filename=practice.png` | the practice page, not the overview |
| Open a practice that is gone | `pw goto $UI/practices/no-such-practice; see "getByRole('heading', { name: 'Practice not found' })"` | `visible` |
| Check for page errors | `pw console error` | only the 404 for `no-such-practice`, and at most a missing favicon |

## Gotchas

- `$MCP/app/` is the real dashboard. It needs a sign-in, which fails here because Auth is stubbed. Use `$UI`.
- playwright-cli prints `### Error` but the next command still runs. Read the output of every step.
