import { parsePractice } from "@/practices/schema";

export const validYaml = `version: 1
id: husky
title: Husky hooks
summary: Keep hooks configured
kind: files
checks:
  - type: file-exists
    path: .husky/pre-commit
`;

export const brokenYaml = `version: 1
id: broken
title: Broken
summary: Invalid check
kind: files
checks:
  - type: file-exist
    path: README.md
`;

export function practice(id: string, yaml: string, files: Record<string, string> = {}) {
  return {
    id,
    folder: id,
    yaml,
    instructions: id === "husky" ? "Install the hook." : null,
    files,
    parsed: parsePractice(yaml, id),
  };
}
