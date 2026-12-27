import { z } from "zod";

export const GitHubOwnerInputSchema = z
  .string()
  .min(1)
  .max(39)
  .regex(/^(?!-)[A-Za-z0-9-]+(?<!-)$/u, "Enter a valid GitHub owner");

const GitHubRepositoryNameSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9._-]+$/u, "Enter a valid repository name")
  .refine((value) => value !== "." && value !== "..", {
    message: "Enter a valid repository name",
  });

export const RepositoryCoordinatesSchema = z.object({
  owner: GitHubOwnerInputSchema,
  repo: GitHubRepositoryNameSchema,
});

/** The subset of a repository response read by repository inventory. */
export const GitHubRepositorySchema = z.looseObject({
  id: z.number(),
  name: z.string(),
  full_name: z.string(),
  private: z.boolean(),
  html_url: z.string().url(),
  default_branch: z.string(),
  archived: z.boolean(),
  fork: z.boolean(),
  pushed_at: z.string().nullable().optional(),
  language: z.string().nullable().optional(),
});

const GitHubBranchCommitSchema = z.looseObject({ sha: z.string() });

export const GitHubBranchSchema = z.looseObject({
  name: z.string(),
  protected: z.boolean().optional(),
  commit: GitHubBranchCommitSchema,
});

const GitHubRequiredStatusChecksSchema = z
  .object({
    contexts: z.array(z.string()).optional(),
    checks: z.array(z.looseObject({ context: z.string().optional() })).optional(),
  })
  .nullable()
  .optional();

/** GitHub reports protection toggles as `{ enabled }`; accept bare booleans too. */
const ProtectionFlagSchema = z
  .union([z.boolean(), z.object({ enabled: z.boolean() }).transform((value) => value.enabled)])
  .optional();

export const GitHubBranchProtectionSchema = z.looseObject({
  required_status_checks: GitHubRequiredStatusChecksSchema,
  enforce_admins: z.object({ enabled: z.boolean().optional() }).nullable().optional(),
  required_pull_request_reviews: z
    .object({
      dismiss_stale_reviews: z.boolean().optional(),
      require_code_owner_reviews: z.boolean().optional(),
      required_approving_review_count: z.number().nullable().optional(),
      require_last_push_approval: z.boolean().optional(),
    })
    .nullable()
    .optional(),
  required_signatures: ProtectionFlagSchema,
  required_linear_history: ProtectionFlagSchema,
  allow_force_pushes: ProtectionFlagSchema,
  allow_deletions: ProtectionFlagSchema,
  required_conversation_resolution: ProtectionFlagSchema,
});

export type GitHubBranchProtection = z.infer<typeof GitHubBranchProtectionSchema>;

export const GitHubTreeSchema = z.object({
  truncated: z.boolean(),
  tree: z
    .array(
      z.object({
        path: z.string().max(1024),
        type: z.string(),
        mode: z.string(),
        sha: z.string().regex(/^[a-f0-9]{40}$/u),
        size: z.number().int().nonnegative().optional(),
      }),
    )
    .max(100_000),
});
