Put a `.agents/skills/verify/SKILL.md` at the project root. In a monorepo,
individual applications can own their verification procedures instead. Use
YAML frontmatter with the name `verify` and a description that identifies
the project and when the procedure is useful.

Document one reproducible check of the behavior that users depend on.
Include setup, commands or manual steps, an observable result, and how to
stop any services and remove temporary state. Prefer disposable data and
unused ports. Describe which external services are replaced by fixtures
and which parts still require a separate check.

Link to existing commands, scripts or feature guides where they already
capture the procedure. A skill does not authorize a deployment or access
to real accounts.

Shipshape looks for at least one tracked skill and checks each matching
file for valid frontmatter and a body beyond headings and comments. It
reads the files at the evaluated commit without running any instructions.
Whether the steps prove the intended behavior requires human review.
