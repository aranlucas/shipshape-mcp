import type { PracticeSummary, RepoSummary } from "@/api/contract";

export function practiceSummary(
  id: string,
  kind: "files" | "settings",
  valid = true,
): PracticeSummary {
  return {
    id,
    title: id,
    summary: `${id} summary`,
    kind,
    valid,
    error: valid ? null : "checks.0.type: Invalid option",
    origin: "custom",
    matchesBuiltIn: false,
  };
}

export function repoSummary(fullName: string, flags: Partial<RepoSummary> = {}): RepoSummary {
  const [owner = "owner", name = "repo"] = fullName.split("/");

  return {
    fullName,
    owner,
    name,
    private: false,
    archived: false,
    fork: false,
    language: "TypeScript",
    defaultBranch: "main",
    pushedAt: null,
    url: `https://github.com/${fullName}`,
    ...flags,
  };
}
