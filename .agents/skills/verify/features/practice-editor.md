# Practice editor

The owner writes a practice as YAML with optional instructions, and Shipshape saves it to the catalog repository. Here the fixture API takes the place of that repository.

## Sub-features

- Create, edit and delete a practice.
- Validation that names the wrong field.
- A confirmation step before a delete.

## How to get to it (user POV)

Open **Practices** in the dashboard, then add a practice or open an existing one.

## Driving it with playwright-cli

Preconditions: the dashboard passes Doctor and `pw open $UI/practices/new` has run. These are defined:

```sh
yaml() { printf 'version: 1\nid: audit-example # comment\ntitle: Audit example\nsummary: Verify the practice lifecycle\nkind: %s\nchecks:\n  - type: file-exists\n    path: README.md\n' $1; }
saved() { curl -s -w ' %{http_code}\n' $UI/api/practices/audit-example; }
```

| User action | Command | Observable result |
| --- | --- | --- |
| Write a practice with a bad kind | `see "getByRole('textbox', { name: 'practice.yml' })"; pw fill "getByRole('textbox', { name: 'practice.yml' })" "$(yaml nonsense)"; pw click "getByRole('button', { name: 'Add practice' })"` | no `### Error` |
| Read the problem | `see "getByRole('alert').filter({ hasText: 'kind' })"; saved` | `visible`, then `404` |
| Fix it and save | `pw fill "getByRole('textbox', { name: 'practice.yml' })" "$(yaml files)"; pw click "getByRole('button', { name: 'Add practice' })"; see "getByRole('heading', { name: 'Audit example', exact: true })"` | `visible` |
| Check what was stored | `saved` | the YAML with its comment, `200` |
| Reload with an unsaved edit | `pw fill "getByRole('textbox', { name: 'practice.yml' })" draft; pw reload; see "getByRole('textbox', { name: 'practice.yml' })"; pw --raw eval "el => el.value" "getByRole('textbox', { name: 'practice.yml' })"` | the saved YAML, not `draft` |
| Keep a picture | `pw screenshot --filename=editor.png` | the saved practice |
| Delete it | `pw click "getByRole('button', { name: 'Delete practice', exact: true })"; pw click "getByRole('button', { name: 'Delete practice', exact: true })"; see "getByRole('heading', { level: 1, name: 'Practices' })"; saved` | `visible`, then `404` |

## Gotchas

- The first **Delete practice** click only asks for confirmation.
- Unsaved edits are lost on reload. That is current behavior.
- The real API commits to `aranlucas/practices`. This run never calls it.
