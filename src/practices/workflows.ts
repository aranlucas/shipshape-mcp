import { z } from "zod";
import {
  ConfigObjectSchema,
  isConfigObject,
  configObject as object,
  type ConfigDocument,
  type ConfigValue,
} from "./config-value";

export type WorkflowCheck = "least-privilege-token" | "pinned-actions" | "dependency-review";

export interface WorkflowInspection {
  readonly state: boolean | "unknown";
  readonly actual?: string;
  readonly detail: string | null;
}

interface WorkflowUse {
  reference: string;
  location: string;
}

const Reference = z.string().optional();

const EventList = z.array(z.string());

function stepUses(value: ConfigValue | undefined, location: string): WorkflowUse[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((item, index) => {
    const step = object(item);
    const stepLocation = `${location}.${index}`;
    const reference = Reference.safeParse(step.uses).data;
    const uses = reference ? [{ reference, location: `${stepLocation}.uses` }] : [];

    return [...uses, ...stepUses(step.parallel, `${stepLocation}.parallel`)];
  });
}

function workflowUses(workflow: ConfigDocument): WorkflowUse[] {
  return Object.entries(object(workflow.jobs)).flatMap(([name, value]) => {
    const job = object(value);
    const location = `jobs.${name}`;
    const reference = Reference.safeParse(job.uses).data;
    const uses = reference ? [{ reference, location: `${location}.uses` }] : [];

    return [...uses, ...stepUses(job.steps, `${location}.steps`)];
  });
}

/**
 * The pull_request trigger's options: null for the string and list forms or a bare key, or
 * undefined when the workflow has no such trigger. Lists with non-string entries never match.
 */
export function pullRequestOptions(events: ConfigValue | undefined): ConfigValue | undefined {
  if (events === "pull_request") {
    return null;
  }

  if (Array.isArray(events)) {
    return EventList.safeParse(events).data?.includes("pull_request") ? null : undefined;
  }

  return ConfigObjectSchema.safeParse(events).data?.pull_request;
}

function permissionBlocksAreMinimal(workflow: ConfigDocument): boolean {
  const jobs = object(workflow.jobs);
  const blocks: ConfigValue[] = [];
  const workflowHasPermissions = Object.hasOwn(workflow, "permissions");

  if (workflowHasPermissions) {
    blocks.push(workflow.permissions);
  }

  const jobPermissions = Object.values(jobs).map((job) => {
    const permissions = object(job);

    return Object.hasOwn(permissions, "permissions") ? permissions.permissions : undefined;
  });

  if (
    !workflowHasPermissions &&
    (!jobPermissions.length || jobPermissions.some((item) => item === undefined))
  ) {
    return false;
  }

  blocks.push(...jobPermissions.filter((item) => item !== undefined));

  return blocks.every(
    (block) =>
      isConfigObject(block) &&
      Object.values(block).every((permission) => permission === "read" || permission === "none"),
  );
}

function useIsPinned(reference: string): boolean {
  if (reference.startsWith("./") || reference.startsWith("docker://")) {
    return true;
  }

  const separator = reference.lastIndexOf("@");

  return separator >= 0 && /^[a-f0-9]{40}$/iu.test(reference.slice(separator + 1));
}

function hasDependencyReview(workflow: ConfigDocument): boolean {
  return (
    pullRequestOptions(workflow.on) !== undefined &&
    workflowUses(workflow).some((use) =>
      /^actions\/dependency-review-action@/iu.test(use.reference),
    )
  );
}

export function inspectWorkflow(parsed: ConfigDocument, check: WorkflowCheck): WorkflowInspection {
  if (check === "pinned-actions") {
    const unpinned = workflowUses(parsed).filter((use) => !useIsPinned(use.reference));

    return unpinned.length
      ? {
          state: false,
          actual: unpinned.map((use) => use.reference).join("\n"),
          detail: `Pin remote Actions and reusable workflows to full commit SHAs: ${unpinned.map((use) => `${use.location}: ${use.reference}`).join("; ")}`,
        }
      : { state: true, detail: null };
  }

  if (check === "least-privilege-token") {
    const state = permissionBlocksAreMinimal(parsed);

    return {
      state,
      detail: state
        ? null
        : "Declare read/none token permissions at workflow or every job level; write scopes and read-all/write-all are not accepted.",
    };
  }

  const state = hasDependencyReview(parsed);

  return {
    state,
    detail: state
      ? null
      : "No dependency-review Action triggered by pull_request was found in this workflow.",
  };
}
