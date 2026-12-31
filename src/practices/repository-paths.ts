export function isPackageManifestPath(path: string): boolean {
  return path === "package.json" || path.endsWith("/package.json");
}

export function isEnvSchemaPath(path: string): boolean {
  return path === ".env.schema" || path.endsWith("/.env.schema");
}

export function isWorkflowPath(path: string): boolean {
  return /^\.github\/workflows\/[^/]+\.ya?ml$/u.test(path);
}

export function isActionManifestPath(path: string): boolean {
  return /(?:^|\/)action\.ya?ml$/u.test(path);
}
