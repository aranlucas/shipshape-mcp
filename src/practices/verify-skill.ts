import { z } from "zod";
import { type CheckOutcome, firstNonPassing } from "./checks/result";
import { readTextFile } from "./repository-files";
import { isVerifySkillPath, VERIFY_SKILL } from "./repository-paths";
import type { RepoSnapshot } from "./snapshot";
import { parseYaml } from "./yaml";

const Header = z.object({
  name: z.literal("verify"),
  description: z.string().trim().min(1),
});

function inspectFile(snapshot: RepoSnapshot, path: string): CheckOutcome {
  const file = readTextFile(snapshot, path);

  if (file.status !== "available") {
    return { state: "unknown", path, detail: "Verification skill unavailable at this commit." };
  }

  const lines = file.value.replace(/^\uFEFF/u, "").split(/\r?\n/u);
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");

  if (lines[0]?.trimEnd() !== "---" || end < 1) {
    return {
      state: "fail",
      path,
      detail: "Start the verification skill with YAML frontmatter delimited by ---.",
    };
  }

  try {
    const header = parseYaml(lines.slice(1, end).join("\n"));

    if (!Header.safeParse(header).success) {
      return {
        state: "fail",
        path,
        detail: "Use name ‘verify’ and describe when to run this project’s checks.",
      };
    }
  } catch {
    return { state: "fail", path, detail: "Use valid YAML frontmatter with unique fields." };
  }

  const body = lines
    .slice(end + 1)
    .join("\n")
    .replaceAll(/<!--[\s\S]*?-->/gu, "");

  const instructions = body.split("\n").some((line) => {
    const content = line.trim();

    return content.length > 0 && !/^(?:#{1,6}\s|\u0060{3}|~{3})/u.test(content);
  });

  if (!instructions) {
    return {
      state: "fail",
      path,
      detail:
        "Include verification steps and the result to expect, or link to the project runbook.",
    };
  }

  return { state: "pass", path };
}

export function inspectVerifySkill(snapshot: RepoSnapshot): CheckOutcome {
  const tree = snapshot.tree;

  if (!tree || tree.truncated) {
    return {
      state: "unknown",
      detail: "A complete repository tree is required to find verification skills.",
    };
  }

  const paths = [...tree.paths].filter(isVerifySkillPath).toSorted();

  if (paths.length === 0) {
    return {
      state: "fail",
      path: VERIFY_SKILL,
      pathMissing: true,
      detail: "Add a project verification skill at the root or in an application directory.",
    };
  }

  const issue = firstNonPassing(paths.map((path) => inspectFile(snapshot, path)));

  return (
    issue ?? {
      state: "pass",
      path: paths[0],
      detail: `Verification skills checked: ${paths.length}.`,
    }
  );
}
