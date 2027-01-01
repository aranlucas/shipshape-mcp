import { z } from "zod";
import {
  ConfigObjectSchema,
  isConfigObject,
  isConfigObjectMap,
  type ConfigDocument,
  type ConfigValue,
} from "./config-value";
import type { CheckOutcome } from "./checks/result";
import { inspectDraftJobGuard } from "./draft-job-guard";
import { readYamlObject } from "./repository-files";
import { calledWorkflow } from "./reusable-workflow";
import { isWorkflowPath } from "./repository-paths";
import { pullRequestOptions } from "./workflows";
import type { RepoSnapshot } from "./snapshot";

const REQUIRED_EVENTS = ["opened", "synchronize", "reopened", "ready_for_review"];

// Unknown GitHub Actions activities need review before recommending new triggers.
// https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request
const Activity = z.enum([
  ...REQUIRED_EVENTS,
  "assigned",
  "auto_merge_disabled",
  "auto_merge_enabled",
  "closed",
  "converted_to_draft",
  "demilestoned",
  "dequeued",
  "edited",
  "enqueued",
  "labeled",
  "locked",
  "milestoned",
  "review_request_removed",
  "review_requested",
  "unassigned",
  "unlabeled",
  "unlocked",
]);

const ActivityTypes = z.array(Activity).min(1);

const WorkflowEvents = z.union([
  z.string().min(1),
  z.array(z.string()).min(1),
  ConfigObjectSchema.refine((events) => Object.keys(events).length > 0),
]);

type EventInspection =
  | { scope: "closed-only" }
  | { scope: "unknown"; detail: string }
  | { scope: "checks"; results: CheckOutcome[] };

function inspectEvents(options: ConfigValue): EventInspection {
  const parsed = options === null ? {} : ConfigObjectSchema.safeParse(options).data;

  if (!parsed) {
    return {
      scope: "unknown",
      detail: "The pull_request trigger is not a supported event mapping.",
    };
  }

  const types =
    parsed.types === undefined
      ? ["opened", "synchronize", "reopened"]
      : ActivityTypes.safeParse(parsed.types).data;

  if (!types) {
    return {
      scope: "unknown",
      detail:
        "Review the pull_request activity types. The list is malformed or contains an unrecognized activity.",
    };
  }

  // Adding lifecycle triggers to close-only cleanup could delete a live preview.
  if (types.every((type) => type === "closed")) {
    return { scope: "closed-only" };
  }

  const missing = REQUIRED_EVENTS.filter((event) => !types.includes(event));

  const results: CheckOutcome[] = missing.length
    ? [
        {
          state: "fail",
          detail: `Add pull_request types ${missing.join(", ")} while preserving existing triggers and activity types.`,
        },
      ]
    : [];

  if (Object.hasOwn(parsed, "paths") || Object.hasOwn(parsed, "paths-ignore")) {
    results.push({
      state: "unknown",
      detail:
        "Path filters can prevent the replacement run needed for cancellation. Review trusted cleanup that cancels only older heads and rechecks the current head; never check out PR code in privileged cleanup.",
    });
  }

  return { scope: "checks", results };
}

interface GroupInspection {
  result: CheckOutcome;
  key?: string;
}

// Evaluate only the PR branch of well-known expressions. A separate key on push
// lets each release finish even when several commits reach the default branch.
const PR_FORMAT =
  /^\s*github\.event_name\s*==\s*'pull_request'\s*&&\s*format\(\s*'([\w.-]+)\{0\}'\s*,\s*github\.event\.(?:pull_request\.)?number\s*\)\s*\|\|\s*format\(\s*'[\w.-]+\{0\}'\s*,\s*github\.run_id\s*\)\s*$/iu;

const PR_NUMBER = "github.event.pull_request.number";

function pullRequestGroup(value: string): string {
  return value.replaceAll(/\$\{\{(.*?)\}\}/gsu, (token, expression: string) => {
    const formatted = PR_FORMAT.exec(expression);

    if (formatted) {
      return `${formatted[1]}\${{ ${PR_NUMBER} }}`;
    }

    // Deployment payloads are absent on pull_request. Keep the PR branch
    // only when the fallback is a ref or a simple literal.
    if (/^\s*github\.event_name\s*$/iu.test(expression)) {
      return "pull_request";
    }

    if (/^\s*github\.event\.deployment\.id\s*\|\|\s*github\.ref\s*$/iu.test(expression)) {
      return "${{ github.ref }}";
    }

    const state = /^\s*github\.event\.deployment_status\.state\s*\|\|\s*'([\w.-]+)'\s*$/iu.exec(
      expression,
    );

    if (state) {
      return state[1];
    }

    const context = expression.replaceAll(/\s/gu, "").toLowerCase();

    if (
      /^github\.event\.(?:pull_request\.)?number(?:\|\|(?:github\.(?:run_id|ref)|'[\w.-]+'))?$/u.test(
        context,
      )
    ) {
      return `\${{ ${PR_NUMBER} }}`;
    }

    return token;
  });
}

function inspectGroup(value: ConfigValue | undefined, name: string): GroupInspection {
  const parsed = z.string().trim().min(1).safeParse(value);

  if (!parsed.success) {
    return {
      result: {
        state: "fail",
        detail:
          "Declare a workflow concurrency group with a unique workflow prefix and PR number or ref.",
      },
    };
  }

  const text = pullRequestGroup(parsed.data);
  const expressions = [...text.matchAll(/\$\{\{(.*?)\}\}/gsu)];
  const contexts = expressions.map((match) => match[1].replaceAll(/\s/gu, "").toLowerCase());
  const literals = text.replaceAll(/\$\{\{.*?\}\}/gsu, "");

  if (
    contexts.some((context) =>
      /github\.(?:sha|run_id|run_number|run_attempt)\b|pull_request\.head\.sha/u.test(context),
    )
  ) {
    return {
      result: {
        state: "fail",
        detail:
          "Keep concurrency keys stable across commits; remove commit SHAs, run IDs, run numbers and run attempts.",
      },
    };
  }

  const supported = ["github.workflow", "github.ref", PR_NUMBER];

  if (literals.includes("${{") || contexts.some((context) => !supported.includes(context))) {
    return {
      result: {
        state: "unknown",
        detail:
          "The concurrency group uses an unsupported expression; review stability and workflow isolation.",
      },
    };
  }

  const identity = contexts.some((context) => supported.slice(1).includes(context));
  const prefix = contexts.includes("github.workflow") || /[\w]/u.test(literals);

  if (!identity || !prefix) {
    return {
      result: {
        state: "fail",
        detail: "Use a unique workflow prefix and PR number or ref in the concurrency group.",
      },
    };
  }

  // Resolve the workflow name to detect shared literal keys and duplicate names.
  const key = text
    .replaceAll(/\$\{\{(.*?)\}\}/gsu, (_match, expression: string) => {
      const context = expression.replaceAll(/\s/gu, "").toLowerCase();

      return context === "github.workflow" ? name : `\${{${context}}}`;
    })
    .toLowerCase();

  return { key, result: { state: "pass" } };
}

function cancellationEnabled(value: ConfigValue | undefined): boolean | null {
  if (value === true || value === false || value === undefined) {
    return value === true;
  }

  const parsed = z.string().safeParse(value);

  if (!parsed.success) {
    return null;
  }

  const text = parsed.data.trim();

  const expression = (
    text.startsWith("${{") && text.endsWith("}}") ? text.slice(3, -2) : text
  ).trim();

  return /^(?:true|github\.event_name\s*==\s*'pull_request'|'pull_request'\s*==\s*github\.event_name)$/iu.test(
    expression,
  )
    ? true
    : expression === "false"
      ? false
      : null;
}

function isolatedCallee(snapshot: RepoSnapshot, path: string, job: ConfigDocument) {
  const target = calledWorkflow(snapshot, path, job.uses);

  return (
    job.steps === undefined &&
    target &&
    target.concurrency === undefined &&
    isConfigObjectMap(target.jobs) &&
    Object.values(target.jobs).every((child) => child.concurrency === undefined)
  );
}

function jobKey(value: ConfigValue | undefined): string | undefined {
  const key = z
    .string()
    .trim()
    .min(1)
    .safeParse(isConfigObject(value) ? value.group : value)
    .data?.toLowerCase();

  if (!key || (!isConfigObject(value) && key.includes("${{"))) {
    return;
  }

  return key;
}

// A dynamic job suffix can contain a SHA even though the workflow key must
// remain stable. Only prove separation using the part before the first expression.
function distinctGroups(a: string, b: string) {
  const [left] = a.split("${{", 1);
  const [right] = b.split("${{", 1);

  if (!left.startsWith(right) && !right.startsWith(left)) {
    return true;
  }

  if (left === a && right === b) {
    return a !== b;
  }

  // A constant deployment queue can share the caller's prefix, but a PR
  // number will never expand to a non-numeric queue name.
  if (a === left + "${{" + PR_NUMBER + "}}" && b === right) {
    return !/^\d+$/u.test(b.slice(left.length));
  }

  return false;
}

function inspectJobs(
  workflow: ConfigDocument,
  snapshot: RepoSnapshot,
  path: string,
  workflowKey?: string,
): CheckOutcome[] {
  const jobs = workflow.jobs;

  if (!isConfigObject(jobs) || !Object.keys(jobs).length) {
    return [{ state: "unknown", detail: "Workflow jobs could not be read or are empty." }];
  }

  const jobGroups = Object.entries(jobs).filter(
    ([, job]) => isConfigObject(job) && job.concurrency !== undefined,
  );

  return Object.entries(jobs).flatMap(([id, job]) => {
    if (!isConfigObject(job)) {
      return [{ state: "unknown", detail: `jobs.${id} could not be read.` }];
    }

    const guard = inspectDraftJobGuard(job.if);

    const results: CheckOutcome[] =
      guard === true
        ? []
        : [
            {
              state: guard === false ? "fail" : "unknown",
              detail:
                guard === false
                  ? `Add github.event.pull_request.draft != true as a mandatory AND condition to jobs.${id}.if, preserving its existing condition. Step guards do not prevent runner allocation.`
                  : `Review jobs.${id}.if; its draft exclusion could not be established statically.`,
            },
          ];

    if (job.uses !== undefined && !isolatedCallee(snapshot, path, job)) {
      results.push({
        state: "unknown",
        detail: `Review reusable workflow jobs.${id}: caller and callee concurrency keys must be distinct because github.workflow is inherited. Called workflow internals are not verified.`,
      });
    }

    const key = jobKey(job.concurrency);

    if (
      job.concurrency !== undefined &&
      (!key ||
        !workflowKey ||
        jobGroups.length > 128 ||
        !distinctGroups(workflowKey, key) ||
        jobGroups.some(([siblingId, sibling]) => {
          const other = isConfigObject(sibling) && jobKey(sibling.concurrency);

          return id !== siblingId && (!other || !distinctGroups(key, other));
        }))
    ) {
      results.push({
        state: "unknown",
        detail: `Review jobs.${id}.concurrency for collisions with workflow and sibling job groups.`,
      });
    }

    return results;
  });
}

export function inspectPrWorkflowEfficiency(snapshot: RepoSnapshot): CheckOutcome {
  if (!snapshot.tree) {
    return { state: "unknown", detail: snapshot.treeError ?? "Repository tree unavailable." };
  }

  const paths = [...snapshot.tree.paths].filter(isWorkflowPath).toSorted();

  const results: CheckOutcome[] = [];
  const groups = new Map<string, string>();
  const inspected: string[] = [];
  let hasClosedOnly = false;

  for (const path of paths) {
    const file = readYamlObject(snapshot, path, "Workflow could not be read or parsed.");

    if (file.status !== "available") {
      results.push({
        state: "unknown",
        path,
        detail:
          file.status === "unavailable" ? file.detail : "Workflow could not be read or parsed.",
      });
      continue;
    }

    const workflow = file.value;
    const triggers = WorkflowEvents.safeParse(workflow.on);

    if (!triggers.success) {
      results.push({ state: "unknown", path, detail: "Workflow triggers could not be read." });
      continue;
    }

    const options = pullRequestOptions(triggers.data);

    if (options === undefined) {
      continue;
    }

    const events = inspectEvents(options);

    if (events.scope === "closed-only") {
      hasClosedOnly = true;
      continue;
    }

    if (events.scope === "unknown") {
      results.push({ state: "unknown", path, detail: events.detail });
      continue;
    }

    inspected.push(path);
    const concurrency = ConfigObjectSchema.safeParse(workflow.concurrency).data;

    const group = inspectGroup(
      concurrency?.group,
      z.string().safeParse(workflow.name).data ?? path,
    );

    const cancellation = cancellationEnabled(concurrency?.["cancel-in-progress"]);

    const inspections = [
      ...events.results,
      group.result,
      ...inspectJobs(workflow, snapshot, path, group.key),
    ];

    if (cancellation !== true) {
      inspections.push({
        state: cancellation === false ? "fail" : "unknown",
        detail:
          "Enable workflow cancel-in-progress for every configured pull_request activity; conditional cancellation requires review.",
      });
    }

    if (group.key) {
      const other = groups.get(group.key);

      if (other) {
        inspections.push({
          state: "fail",
          detail: `Concurrency group collides with ${other}; use a unique workflow prefix.`,
        });
      }

      groups.set(group.key, path);
    }

    results.push(...inspections.map((result) => ({ ...result, path })));
  }

  return (
    results.find((result) => result.state === "fail") ??
    results.find((result) => result.state === "unknown") ??
    (snapshot.tree.truncated
      ? { state: "unknown", detail: "The repository tree was truncated." }
      : {
          state: "pass",
          path: inspected[0] ?? null,
          detail: inspected.length
            ? `Checked ${inspected.length} pull_request workflow${inspected.length === 1 ? "" : "s"} for cancellation, lifecycle events and job-level draft guards. Static evidence does not prove runtime cancellation.`
            : hasClosedOnly
              ? "All pull_request triggers run only on closed. No PR checks to assess."
              : "No pull_request workflows found.",
        })
  );
}
