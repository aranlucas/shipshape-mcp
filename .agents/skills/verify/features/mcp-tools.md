# MCP tools

An MCP client signed in as the owner reads practice results through four read-only tools: `practices_overview`, `repo_practices`, `practice_detail` and `maintenance_priorities`.

## Sub-features

- Owner-only access with a bearer token.
- A ranked list of what to fix, with evidence.
- Results per repository and per practice.
- Tool errors a model can act on.

## How to get to it (user POV)

Add `/mcp` as a server in an MCP client, sign in through Auth, and ask what to fix next.

## Driving it with MCP Inspector

Preconditions: `practice-evaluation.md` has run, so D1 holds results. `call() { inspect --header "$AUTH" --method tools/call --tool-name "$@"; }` is defined.

| User action | Command | Observable result |
| --- | --- | --- |
| Connect without signing in | `inspect --method tools/list; echo $?` | `auth_required`, exit 3 |
| Connect as another user | `inspect --header "Authorization: Bearer $(cat $VERIFY_STATE/stranger-token)" --method tools/list; echo $?` | `Forbidden`, exit 3 |
| List the tools | `inspect --header "$AUTH" --method tools/list --strict > $EVIDENCE/tools.json; echo $?` | exit 0 |
| Ask what to fix | `call maintenance_priorities --tool-arg limit=1 \| jq -r '.result.structuredContent.actions[].practice.id'` | `squash-only-merges` |
| Look at one repository | `call repo_practices --tool-arg owner=octo repo=demo > $EVIDENCE/demo.json; jq -r '.result.structuredContent.practices[] \| "\(.result.state) \(.practice.id)"' $EVIDENCE/demo.json` | includes `fail pinned-actions` and `unknown allow-auto-merge` |
| Filter the overview | `call practices_overview --tool-arg state=unknown \| jq -c '.result.structuredContent.results["octo/demo"] \| keys'` | includes `allow-auto-merge`, not `pinned-actions` |
| Read one practice | `call practice_detail --tool-arg id=pinned-actions > $EVIDENCE/practice.json; echo $?` | exit 0 |
| Ask for an unknown repository | `call repo_practices --tool-arg owner=octo repo=nope; echo $?` | `Repository not found`, exit 5 |
| Ask for an unknown practice | `call practice_detail --tool-arg id=nope; echo $?` | `isError`, exit 5 |
| Pass a bad limit | `call maintenance_priorities --tool-arg limit=0; echo $?` | names `limit`, exit 5 |

## Gotchas

- `allow-auto-merge` is `unknown` because the GitHub stub withholds that setting. If it reads `pass`, evidence handling is broken.
- Inspector exits 5 when a tool returns `isError`. Exit 0 with an error in the text means the tool hid its failure.
- `MCP_STORAGE_DIR` keeps Inspector away from saved logins in the home folder.
