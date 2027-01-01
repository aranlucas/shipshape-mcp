import { z } from "zod";
import {
  isConfigObject,
  isConfigObjectMap,
  type ConfigDocument,
  type ConfigValue,
} from "./config-value";
import { readYamlObject } from "./repository-files";
import { isWorkflowPath } from "./repository-paths";
import type { RepoSnapshot } from "./snapshot";

// Only GitHub's public, commit-pinned, top-level workflow syntax. Keep the
// authority and path fixed; a uses string is never treated as an arbitrary URL.
const Reference = z.string();

export function pinnedWorkflowUrl(reference: string): string | undefined {
  const pin =
    /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/(\w[\w.-]{0,99})\/(\.github\/workflows\/[\w-][\w.-]{0,190}\.ya?ml)@([\dA-Fa-f]{40})$/u.exec(
      reference,
    );

  if (!pin || pin[0] !== reference) {
    return;
  }

  const [, owner, repo, path, sha] = pin;

  return "https://raw.githubusercontent.com/" + owner + "/" + repo + "/" + sha + "/" + path;
}

export function pinnedWorkflowReferences(snapshot: RepoSnapshot): Set<string> {
  const references = new Set<string>();

  for (const path of snapshot.tree?.paths ?? []) {
    if (!isWorkflowPath(path)) {
      continue;
    }

    const file = readYamlObject(snapshot, path, "Unreadable workflow");

    if (file.status !== "available" || !isConfigObjectMap(file.value.jobs)) {
      continue;
    }

    for (const job of Object.values(file.value.jobs)) {
      const use = Reference.safeParse(job.uses).data;

      if (use && pinnedWorkflowUrl(use)) {
        references.add(use);
      }
    }
  }

  return references;
}

function callable(events: ConfigValue | undefined): boolean {
  return (
    events === "workflow_call" ||
    (Array.isArray(events) && events.includes("workflow_call")) ||
    (isConfigObject(events) &&
      Object.hasOwn(events, "workflow_call") &&
      (events.workflow_call === null || isConfigObject(events.workflow_call)))
  );
}

function validStep(step: ConfigValue): boolean {
  if (!isConfigObject(step) || step.parallel !== undefined) {
    return false;
  }

  if (step.run !== undefined) {
    return step.uses === undefined && Boolean(Reference.safeParse(step.run).data?.trim());
  }

  return Boolean(Reference.safeParse(step.uses).data?.trim());
}

export function calledWorkflow(
  snapshot: RepoSnapshot,
  caller: string,
  value: ConfigValue | undefined,
): ConfigDocument | undefined {
  const use = Reference.safeParse(value).data;

  if (!use) {
    return;
  }

  let workflow: ConfigDocument | undefined;

  if (use.startsWith("./")) {
    const path = use.slice(2);

    if (path === caller || !isWorkflowPath(path) || !snapshot.tree?.paths.has(path)) {
      return;
    }

    const file = readYamlObject(snapshot, path, "Unreadable workflow");

    if (file.status === "available") {
      workflow = file.value;
    }
  } else if (pinnedWorkflowUrl(use)) {
    workflow = snapshot.publicWorkflows?.get(use);
  }

  if (!workflow || !callable(workflow.on) || !isConfigObjectMap(workflow.jobs)) {
    return;
  }

  const jobs = Object.values(workflow.jobs);

  if (
    !jobs.length ||
    !jobs.every(
      (job) =>
        job.uses === undefined &&
        Array.isArray(job.steps) &&
        job.steps.length > 0 &&
        job.steps.every(validStep),
    )
  ) {
    return;
  }

  return workflow;
}
