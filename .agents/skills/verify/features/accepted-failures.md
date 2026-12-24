# Accepted failures

The owner can accept a failure in one repository, with a reason. It then shows as accepted, never as a pass, and leaves the "Fix next" ranking until the exception ends or is removed.

## Sub-features

- Accept with a reason, edit the reason, and remove the exception.
- Ranking counts that follow the change.

## How to get to it (user POV)

Open a repository from the dashboard and choose **Accept this failure** next to a failing practice.

## Driving it with playwright-cli

Preconditions: the dashboard passes Doctor and `pw open $UI/repos/aranlucas/vienna-travel` has run. These are defined:

```sh
TITLE='Prevent wasted GitHub Actions runs'
REASON="getByRole('textbox', { name: 'Why is this failure acceptable here?' })"
state() { curl -s $UI/api/repos/aranlucas/vienna-travel | jq -c '.practices[] | select(.practice.id == "pr-workflow-efficiency") | [.result.state, .result.exception.reason]'; }
```

| User action | Command | Observable result |
| --- | --- | --- |
| Look at the ranking | `see "locator('#fix-next li:first-child', { hasText: '10 repositories' })"; state` | `visible`, `["fail",null]` |
| Accept the failure | `pw click "getByRole('button', { name: 'Accept $TITLE failing' })"; pw fill "$REASON" "Used twice a year."; pw click "getByRole('button', { name: 'Accept failure', exact: true })"` | no `### Error` |
| See it accepted | `see "locator('.entry-accepted', { hasText: 'Used twice a year.' })"; see "locator('#fix-next li:first-child', { hasText: '9 repositories' })"; state` | `visible` twice, `["accepted","Used twice a year."]` |
| Keep a picture | `pw screenshot --filename=accepted.png` | the reason, under an accepted mark |
| Reload | `pw reload; see "locator('.entry-accepted', { hasText: 'Used twice a year.' })"` | `visible` |
| Remove the exception | `pw click "getByRole('button', { name: 'Remove the exception for $TITLE' })"; see "locator('#fix-next li:first-child', { hasText: '10 repositories' })"; state` | `visible`, `["fail",null]` |

## Gotchas

- An accepted failure that reads as `pass` anywhere is a bug.
- The fixture does not enforce the Worker's reason length or date rules. `test/workers/exceptions.test.ts` covers those.
