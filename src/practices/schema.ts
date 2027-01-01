import { parseDocument } from "yaml";
import { z } from "zod";

const BOOLEAN_PROTECTION_KEYS = [
  "enforceAdmins",
  "requiredConversationResolution",
  "requiredLinearHistory",
  "requiredSignatures",
  "allowForcePushes",
  "allowDeletions",
  "requireCodeOwnerReviews",
  "requireLastPushApproval",
  "dismissStaleReviews",
] as const;

export const RepoPath = z
  .string()
  .min(1)
  .max(240)
  .refine(
    (path) => !path.startsWith("/") && !path.split("/").includes(".."),
    "Use a repository-relative path without ..",
  )
  .refine(
    // Git paths have no such segments, so the path would never match a tracked file.
    (path) => path === "." || path.split("/").every((part) => part && part !== "."),
    "Use a path without ./, // or a trailing slash",
  );

const Scalar = z.union([z.string(), z.number(), z.boolean()]);

type ScalarValue = z.infer<typeof Scalar>;

export type PathPredicate =
  | { kind: "equals"; value: ScalarValue }
  | { kind: "exists"; value: boolean };

function pathPredicate(
  equals: ScalarValue | undefined,
  exists: boolean | undefined,
): PathPredicate {
  return equals === undefined
    ? { kind: "exists", value: exists === true }
    : { kind: "equals", value: equals };
}

const pathCheck = <T extends "json-path" | "yaml-path">(type: T) =>
  z
    .strictObject({
      type: z.literal(type),
      file: RepoPath,
      path: z.string().min(1).max(200),
      equals: Scalar.optional(),
      exists: z.boolean().optional(),
    })
    .superRefine((value, context) => {
      if ((value.equals === undefined) === (value.exists === undefined)) {
        context.addIssue({ code: "custom", message: "Provide exactly one of equals or exists" });
      }
    });

const JsonPathCheck = pathCheck("json-path");

const YamlPathCheck = pathCheck("yaml-path");

const BranchProtectionCheck = z.discriminatedUnion("key", [
  z.strictObject({
    type: z.literal("branch-protection"),
    key: z.enum([...BOOLEAN_PROTECTION_KEYS, "required_linear_history"]),
    equals: z.boolean(),
    branch: z.string().max(255).optional(),
  }),
  z.strictObject({
    type: z.literal("branch-protection"),
    key: z.literal("requiredApprovingReviews"),
    equals: z.number().int().min(0),
    branch: z.string().max(255).optional(),
  }),
  z.strictObject({
    type: z.literal("branch-protection"),
    key: z.literal("requiredStatusChecks"),
    // Equality compares context names as a set; GitHub's order is immaterial.
    equals: z.array(z.string().min(1).max(255)).max(100),
    branch: z.string().max(255).optional(),
  }),
]);

const CheckDefinitionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("portless-dev"), directory: RepoPath.default(".") }),
  z.strictObject({ type: z.literal("cloudflare-cf-cli") }),
  z.strictObject({ type: z.literal("cloudflare-public-assets") }),
  z.strictObject({ type: z.literal("verify-skill") }),
  z.strictObject({ type: z.literal("infisical-varlock") }),
  z.strictObject({ type: z.literal("ci-required-checks") }),
  z.strictObject({ type: z.literal("ci-test-script") }),
  z.strictObject({ type: z.literal("pr-workflow-efficiency") }),
  z.strictObject({ type: z.literal("package-manager-lock") }),
  z.strictObject({ type: z.literal("preferred-package-manager") }),
  z.strictObject({ type: z.literal("pnpm-setup") }),
  z.strictObject({ type: z.literal("vitest-test-script") }),
  z.strictObject({ type: z.literal("required-package-scripts") }),
  z.strictObject({ type: z.literal("husky-lint-staged") }),
  z.strictObject({
    type: z.literal("oxforge-format"),
    directory: RepoPath.default("."),
  }),
  z.strictObject({
    type: z.literal("oxforge"),
    directory: RepoPath.default("."),
    minimumVersion: z
      .string()
      .regex(/^\d+\.\d+\.\d+$/u)
      .default("0.2.0"),
  }),
  z.strictObject({
    type: z.literal("dependabot-grouped"),
    path: RepoPath.default(".github/dependabot.yml"),
    schedule: z
      .strictObject({
        interval: z.string().optional(),
        day: z.string().optional(),
        time: z.string().optional(),
        timezone: z.string().optional(),
      })
      .optional(),
  }),
  z.strictObject({
    type: z.literal("file-exists"),
    path: RepoPath,
    absent: z.boolean().default(false),
  }),
  z.strictObject({
    type: z.literal("file-matches"),
    path: RepoPath,
    source: RepoPath.refine(
      (source) => source.startsWith("files/"),
      "source must point inside files/",
    ),
  }),
  z.strictObject({
    type: z.literal("file-contains"),
    path: RepoPath,
    text: z.string().min(1).max(500),
  }),
  JsonPathCheck,
  YamlPathCheck,
  z.strictObject({
    type: z.literal("dependency"),
    file: RepoPath.default("package.json"),
    name: z.string().min(1).max(214),
    version: z.string().min(1).max(100).optional(),
  }),
  z.strictObject({
    type: z.literal("setting"),
    key: z.string().regex(/^[a-z_]+(\.[a-z_]+)*$/u),
    equals: Scalar,
  }),
  BranchProtectionCheck,
  z.strictObject({
    type: z.literal("workflow"),
    check: z.enum(["least-privilege-token", "pinned-actions", "dependency-review"]),
  }),
]);

export const CheckSchema = CheckDefinitionSchema.transform((check) => {
  switch (check.type) {
    case "json-path":
    case "yaml-path": {
      const { equals, exists, ...definition } = check;

      return { ...definition, predicate: pathPredicate(equals, exists) };
    }

    case "branch-protection":
      if (check.key === "requiredApprovingReviews" || check.key === "requiredStatusChecks") {
        return check;
      }

      return {
        ...check,
        key: check.key === "required_linear_history" ? "requiredLinearHistory" : check.key,
      };
    case "vitest-test-script":
    case "portless-dev":
    case "verify-skill":
    case "infisical-varlock":
    case "cloudflare-cf-cli":
    case "cloudflare-public-assets":
    case "required-package-scripts":
    case "ci-required-checks":
    case "ci-test-script":
    case "pr-workflow-efficiency":
    case "package-manager-lock":
    case "preferred-package-manager":
    case "pnpm-setup":
    case "dependabot-grouped":
    case "dependency":
    case "file-contains":
    case "file-exists":
    case "file-matches":
    case "husky-lint-staged":
    case "oxforge":
    case "oxforge-format":
    case "setting":
    case "workflow":
      return check;
  }
});

export type Check = z.infer<typeof CheckSchema>;

const AppliesToSchema = z.strictObject({
  owners: z.array(z.string()).optional(),
  visibility: z.enum(["public", "private"]).optional(),
  languages: z.array(z.string()).optional(),
  hasFiles: z.array(RepoPath).optional(),
  usesInfisical: z.literal(true).optional(),
  hasCloudflarePublicAssets: z.literal(true).optional(),
  include: z.array(z.string()).default(["*"]),
  exclude: z.array(z.string()).default([]),
  archived: z.boolean().default(false),
  forks: z.boolean().default(false),
});

export const PracticeIdSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
  .max(64);

const PracticeSchema = z
  .strictObject({
    version: z.literal(1),
    id: PracticeIdSchema,
    title: z.string().min(1).max(80),
    summary: z.string().min(1).max(200),
    kind: z.enum(["files", "settings"]),
    appliesTo: AppliesToSchema.default({
      include: ["*"],
      exclude: [],
      archived: false,
      forks: false,
    }),
    checks: z.array(CheckSchema).min(1).max(40),
  })
  .superRefine((practice, context) => {
    if (practice.kind === "settings") {
      for (const [index, check] of practice.checks.entries()) {
        if (check.type !== "setting" && check.type !== "branch-protection") {
          context.addIssue({
            code: "custom",
            path: ["checks", index],
            message: "settings practices may only use setting and branch-protection checks",
          });
        }
      }
    }
  });

export type Practice = z.infer<typeof PracticeSchema>;

export interface PracticeIssue {
  path: string;
  message: string;
}

export type ParsedPractice =
  | { ok: true; practice: Practice }
  | { ok: false; id: string | null; issues: PracticeIssue[] };

export function parsePractice(yamlText: string, expectedId?: string): ParsedPractice {
  let value: unknown;

  try {
    const document = parseDocument(yamlText, { uniqueKeys: true });

    if (document.errors.length > 0) {
      return {
        ok: false,
        id: null,
        issues: [
          { path: "", message: `Invalid YAML: ${document.errors[0]?.message ?? "parse error"}` },
        ],
      };
    }

    value = document.toJS({ maxAliasCount: 20 });
  } catch (error) {
    return {
      ok: false,
      id: null,
      issues: [
        {
          path: "",
          message: `Invalid YAML: ${error instanceof Error ? error.message : "parse error"}`,
        },
      ],
    };
  }

  const id = z.object({ id: z.string() }).safeParse(value).data?.id ?? null;
  const result = PracticeSchema.safeParse(value);

  if (!result.success) {
    const issues = result.error.issues.flatMap((issue) => {
      if (issue.code === "unrecognized_keys" && issue.path.length === 0) {
        return issue.keys.map((key) => ({ path: key, message: issue.message }));
      }

      return [{ path: issue.path.join("."), message: issue.message }];
    });

    return { ok: false, id, issues };
  }

  if (expectedId !== undefined && result.data.id !== expectedId) {
    return {
      ok: false,
      id,
      issues: [{ path: "id", message: `id must match its folder name "${expectedId}"` }],
    };
  }

  return {
    ok: true,
    practice: result.data,
  };
}

export function checkLabel(check: Check): string {
  switch (check.type) {
    case "portless-dev":
      return `Default web development uses local Portless in ${check.directory}`;
    case "verify-skill":
      return "A project verification skill has a name, description and instructions";
    case "infisical-varlock":
      return "Load Infisical secrets through the Varlock plugin";
    case "cloudflare-cf-cli":
      return "No direct Wrangler dependencies or CLI usage in manifests and workflows";
    case "cloudflare-public-assets":
      return "Tracked public files beside a Workers config are at most 25 MiB each";
    case "ci-required-checks":
      return "ci.yml jobs are required status checks on the default branch";
    case "ci-test-script":
      return "ci.yml runs the declared package test script";
    case "pr-workflow-efficiency":
      return "PR checks cancel superseded runs and skip draft jobs";
    case "package-manager-lock":
      return "Pin the root package manager and commit its matching lockfile";
    case "preferred-package-manager":
      return "Use pnpm or Bun instead of npm";
    case "pnpm-setup":
      return "Use pnpm/setup instead of pnpm/action-setup";
    case "vitest-test-script":
      return "Every package.json has a test script that runs Vitest";
    case "required-package-scripts":
      return "Every package.json declares lint, format, and build scripts";
    case "oxforge-format":
      return `Shared Oxforge formatting with Tailwind sorting when declared in ${check.directory}`;
    case "husky-lint-staged":
      return "Husky initializes and runs configured lint-staged tasks";
    case "oxforge":
      return `Shared Oxforge >= ${check.minimumVersion} in ${check.directory}`;
    case "dependabot-grouped":
      return "One grouped dependency-update pull request";
    case "file-exists":
      return `${check.path} ${check.absent ? "absent" : "exists"}`;
    case "file-matches":
      return `${check.path} matches ${check.source}`;
    case "file-contains":
      return `${check.path} contains ${JSON.stringify(check.text)}`;
    case "json-path":
    case "yaml-path":
      return `${check.file} ${check.path} = ${String(check.predicate.value)}`;
    case "dependency":
      return check.version === undefined
        ? `${check.name} declared`
        : `${check.name} declared at ${check.version}`;
    case "setting":
      return `${check.key} = ${String(check.equals)}`;
    case "branch-protection":
      return `${check.key} = ${String(check.equals)}`;
    case "workflow":
      return check.check === "pinned-actions" ? "Actions pinned to full commit SHAs" : check.check;
  }
}
