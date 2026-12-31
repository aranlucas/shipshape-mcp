export function isPackageManifestPath(path: string): boolean {
  return path === "package.json" || path.endsWith("/package.json");
}

export function isEnvSchemaPath(path: string): boolean {
  return path === ".env.schema" || path.endsWith("/.env.schema");
}

export const VERIFY_SKILL = ".agents/skills/verify/SKILL.md";

export function isVerifySkillPath(path: string): boolean {
  return path === VERIFY_SKILL || path.endsWith(`/${VERIFY_SKILL}`);
}

export function isWorkflowPath(path: string): boolean {
  return /^\.github\/workflows\/[^/]+\.ya?ml$/u.test(path);
}

export function isActionManifestPath(path: string): boolean {
  return /(?:^|\/)action\.ya?ml$/u.test(path);
}
