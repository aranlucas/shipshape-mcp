# Feature map

| Feature | File | Surface |
| --- | --- | --- |
| Practice evaluation | [practice-evaluation.md](practice-evaluation.md) | Webhooks, cron, queue, D1 |
| MCP tools | [mcp-tools.md](mcp-tools.md) | `/mcp` |
| Fix next overview | [fix-next.md](fix-next.md) | Dashboard on fixtures |
| Practice editor | [practice-editor.md](practice-editor.md) | Dashboard on fixtures |
| Accepted failures | [accepted-failures.md](accepted-failures.md) | Dashboard on fixtures |

## Baseline preconditions

Run Launch, Helpers and Doctor from [SKILL.md](../SKILL.md) in the same shell. Run `practice-evaluation.md` before `mcp-tools.md`: an empty database has nothing to read. The dashboard files are independent of each other and of the Worker.

## Proof rules

- A status code or a success message is not proof. Read the row, the tool result or the reloaded page.
- Evidence GitHub does not give must read as `unknown`, never as `pass`.
- The dashboard fixtures live in the dashboard process's memory. Restart it to reset them.
- Say which parts were stubbed. A fixture result says nothing about real GitHub or Auth.
