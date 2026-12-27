import { hasFileEvidence } from "../practices/check-evidence";
import type { CheckResult, RepoSummary } from "../api/contract";

/** Evidence must point at the evaluated commit, never the moving default branch. */
export function evidenceLink(
  repo: RepoSummary,
  sha: string | null,
  check: CheckResult,
): string | null {
  if (!sha || !/^[a-f0-9]{40}$/u.test(sha) || !hasFileEvidence(check.type) || !check.path) {
    return null;
  }

  const segments = check.path.split("/");

  if (segments.some((part) => !part || part === "." || part === "..")) {
    return null;
  }

  const base = `https://github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;

  // A missing file cannot be opened. Show the inspected tree instead.
  const missing =
    check.pathMissing === true || (check.type === "file-exists" && check.actual === "false");

  return missing
    ? `${base}/tree/${sha}`
    : `${base}/blob/${sha}/${segments.map(encodeURIComponent).join("/")}`;
}
