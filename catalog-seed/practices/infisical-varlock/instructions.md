This practice applies when a package declares `@varlock/infisical-plugin`, an
entry point invokes `infisical run`, or a tracked `.env.schema` registers, initializes
or calls the Infisical plugin.
Varlock validation alone and schemas that use a different provider stay out of
scope. Keep credentials and local overrides outside version control.

Install `varlock` and `@varlock/infisical-plugin` in the application's
dependencies or dev dependencies, or share them from a parent workspace.
Register the plugin in the schema header, initialize it for the intended project
and environment, then load secrets. This example uses an OIDC identity.

```dotenv
# @plugin(@varlock/infisical-plugin)
# @initInfisical(projectId=$PROJECT_ID, environment=dev, identityId=$IDENTITY_ID)
# @setValuesBulk(infisicalBulk())
# ---
# @sensitive
API_KEY=
```

For individual keys, omit the bulk decorator and use `API_KEY=infisical()`.
A standalone project without a package manifest can pin a plugin version in
the header, such as `@plugin(@varlock/infisical-plugin@2.1.3)`. See the
[Varlock Infisical guide](https://varlock.dev/plugins/infisical/) for
authentication options.

When the schema declares `INFISICAL_CLIENT_ID` or `INFISICAL_CLIENT_SECRET`,
mark each one `@internal`. Mark the client secret `@sensitive` or enable
`@defaultSensitive` in the schema header. A per-key override takes precedence.
Other identity methods do not require these keys. Shipshape reports dynamic
or duplicate credential flags for review.

Wrap a local development, start or deployment script with
`varlock run -- <command>`, for example `varlock run --inject vars -- portless run vite`.
The check recognizes direct runs in dev, start, deploy, preview, Storybook,
Android, iOS and web scripts, including names such as `dev:api`. A workspace
may point to a shared schema with `varlock.loadPath` in its package manifest.
Packages without these scripts do not need a new entry point.

Shipshape reads tracked schemas and package manifests at the evaluated commit.
It checks declarations only. It never loads an environment, executes a command,
fetches a secret or tests authentication. Incomplete reads, unsupported shell
commands and unresolved imports require review. Schema text stays out of the
persistent snapshot cache and diagnostics.
