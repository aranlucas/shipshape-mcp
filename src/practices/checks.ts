import type { CheckResult } from "../api/contract";
import { inspectLocalCli } from "./local-cli";
import { inspectVerifySkill } from "./verify-skill";
import { inspectInfisicalVarlock } from "./infisical-varlock";
import { inspectNoWrangler } from "./no-wrangler";
import { inspectCloudflarePublicAssets } from "./cloudflare-public-assets";
import { inspectCiRequiredChecks } from "./ci-required-checks";
import { inspectCiTestScript } from "./ci-test-script";
import { inspectPrWorkflowEfficiency } from "./pr-workflow-efficiency";
import {
  inspectFileExists,
  inspectFileMatches,
  inspectFileContains,
  type PracticeFiles,
} from "./checks/files";
import { formatCheckResult, type CheckOutcome } from "./checks/result";
import { inspectSetting, inspectBranchProtection } from "./checks/settings";
import { inspectPath, inspectDependency } from "./checks/structured";
import { inspectWorkflows } from "./checks/workflow";
import { inspectLintStaged } from "./lint-staged";
import { inspectVitestTestScripts } from "./vitest-test-script";
import { inspectRequiredPackageScripts } from "./required-package-scripts";
import type { Check } from "./schema";
import { inspectOxforge, inspectOxforgeFormat, inspectDependabot } from "./semantic-checks";
import type { RepoSnapshot } from "./snapshot";
import { inspectManagerLock } from "./package-manager-lock";
import { inspectPackageManager, inspectPnpmSetup } from "./package-manager";

function inspectCheck(
  check: Check,
  snapshot: RepoSnapshot,
  practiceFiles: PracticeFiles,
): CheckOutcome {
  switch (check.type) {
    case "portless-dev":
      return inspectLocalCli(check, snapshot);
    case "verify-skill":
      return inspectVerifySkill(snapshot);
    case "infisical-varlock":
      return inspectInfisicalVarlock(snapshot);
    case "cloudflare-cf-cli":
      return inspectNoWrangler(snapshot);
    case "cloudflare-public-assets":
      return inspectCloudflarePublicAssets(snapshot);
    case "ci-required-checks":
      return inspectCiRequiredChecks(snapshot);
    case "ci-test-script":
      return inspectCiTestScript(snapshot);
    case "pr-workflow-efficiency":
      return inspectPrWorkflowEfficiency(snapshot);
    case "package-manager-lock":
      return inspectManagerLock(snapshot);
    case "preferred-package-manager":
      return inspectPackageManager(snapshot);
    case "pnpm-setup":
      return inspectPnpmSetup(snapshot);
    case "vitest-test-script":
      return inspectVitestTestScripts(snapshot);
    case "required-package-scripts":
      return inspectRequiredPackageScripts(snapshot);
    case "oxforge-format":
      return inspectOxforgeFormat(check, snapshot);
    case "husky-lint-staged":
      return inspectLintStaged(snapshot);
    case "oxforge":
      return inspectOxforge(check, snapshot);
    case "dependabot-grouped":
      return inspectDependabot(check, snapshot);
    case "file-exists":
      return inspectFileExists(check, snapshot);
    case "file-matches":
      return inspectFileMatches(check, snapshot, practiceFiles);
    case "file-contains":
      return inspectFileContains(check, snapshot);
    case "json-path":
    case "yaml-path":
      return inspectPath(check, snapshot);
    case "dependency":
      return inspectDependency(check, snapshot);
    case "setting":
      return inspectSetting(check, snapshot);
    case "branch-protection":
      return inspectBranchProtection(check, snapshot);
    case "workflow":
      return inspectWorkflows(check, snapshot);
    default:
      check satisfies never;
      throw new Error("Unsupported practice check.");
  }
}

export function runCheck(
  check: Check,
  snapshot: RepoSnapshot,
  practiceFiles: PracticeFiles,
): CheckResult {
  return formatCheckResult(check, inspectCheck(check, snapshot, practiceFiles));
}

interface CheckSummary {
  state: CheckResult["state"];
  failing: number;
  unknown: number;
}

export function aggregate(results: CheckResult[]): CheckSummary {
  const failing = results.filter((item) => item.state === "fail").length;
  const unknown = results.filter((item) => item.state === "unknown").length;

  return { state: failing > 0 ? "fail" : unknown > 0 ? "unknown" : "pass", failing, unknown };
}
