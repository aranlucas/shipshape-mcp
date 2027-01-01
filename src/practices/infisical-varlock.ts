import {
  parseEnvSpecDotEnvFile,
  ParsedEnvSpecFunctionCall,
  ParsedEnvSpecKeyValuePair,
  ParsedEnvSpecStaticValue,
  type ParsedEnvSpecConfigItemValue,
  type ParsedEnvSpecDecorator,
} from "@env-spec/parser";
import { z } from "zod";
import { firstNonPassing, type CheckOutcome } from "./checks/result";
import { joinPath, parentPath, resolvePath } from "./lint-config";
import { readConfigFile, readTextFile } from "./repository-files";
import { isEnvSchemaPath, isPackageManifestPath } from "./repository-paths";
import { invokesShellCommand } from "./shell-command";
import type { RepoSnapshot } from "./snapshot";

const PLUGIN = "@varlock/infisical-plugin";
const Strings = z.record(z.string(), z.string());

const NonEmpty = z.string().trim().min(1);

const Manifest = z.object({
  dependencies: Strings.optional(),
  devDependencies: Strings.optional(),
  scripts: Strings.optional(),
  varlock: z.object({ loadPath: z.string().optional() }).optional(),
});

type Package = z.infer<typeof Manifest>;

function declares(manifest: Package, name: string): boolean {
  return (
    Boolean(manifest.dependencies?.[name]?.trim()) ||
    Boolean(manifest.devDependencies?.[name]?.trim())
  );
}

function resolvesSecret(value: ParsedEnvSpecConfigItemValue | undefined): boolean {
  return (
    value instanceof ParsedEnvSpecFunctionCall &&
    (value.name === "infisical" ||
      value.data.args.values.some((arg) =>
        resolvesSecret(arg instanceof ParsedEnvSpecKeyValuePair ? arg.value : arg),
      ))
  );
}

// Only inspect declarations. Authentication may use an identity instead of a client secret.
function flag(decorators: ParsedEnvSpecDecorator[], name: string): boolean | "unknown" | undefined {
  const matches = decorators.filter((item) => item.name === name);
  const [match] = matches;

  if (!match) {
    return undefined;
  }

  const args = match.bareFnArgs?.values;
  const value = args?.length === 1 ? args[0] : match.value;

  if (matches.length !== 1 || !(value instanceof ParsedEnvSpecStaticValue)) {
    return "unknown";
  }

  return z.boolean().safeParse(value.value).data ?? "unknown";
}

function credentialPolicy(
  file: ReturnType<typeof parseEnvSpecDotEnvFile>,
): CheckOutcome | undefined {
  const defaultSensitive = flag(file.decoratorsArray, "defaultSensitive");

  const requirements = file.configItems.flatMap((item) => {
    if (item.key !== "INFISICAL_CLIENT_ID" && item.key !== "INFISICAL_CLIENT_SECRET") {
      return [];
    }

    const internal = flag(item.decoratorsArray, "internal");

    if (item.key === "INFISICAL_CLIENT_ID") {
      return [internal];
    }

    return [internal, flag(item.decoratorsArray, "sensitive") ?? defaultSensitive];
  });

  if (requirements.some((setting) => !setting)) {
    return {
      state: "fail",
      detail:
        "Mark declared Infisical client credentials @internal and the client secret @sensitive or use @defaultSensitive.",
    };
  }

  if (requirements.includes("unknown")) {
    return { state: "unknown", detail: "Review dynamic or duplicate Infisical credential flags." };
  }

  return undefined;
}

interface SchemaFacts {
  credentials: CheckOutcome | undefined;
  registered: boolean;
  versioned: boolean;
  initialized: boolean;
  resolves: boolean;
  imports: boolean;
}

// Parse syntax only. Never load a plugin, follow an import or evaluate a resolver.
function schemaFacts(source: string): SchemaFacts | "import" | null {
  const file = parseEnvSpecDotEnvFile(source);
  const header = file.decoratorsArray;

  const plugins = header.flatMap((decorator) => {
    const first = decorator.bareFnArgs?.values[0];

    return decorator.name === "plugin" && first instanceof ParsedEnvSpecStaticValue
      ? [z.string().safeParse(first.value).data]
      : [];
  });

  const versioned = plugins.some((value) =>
    /^@varlock\/infisical-plugin@\d+\.\d+\.\d+(?:-[\w.-]+)?$/u.test(value ?? ""),
  );

  const registered = versioned || plugins.includes(PLUGIN);
  const initializers = header.filter((item) => item.name === "initInfisical");

  const bulk = header.filter((item) => {
    const first = item.bareFnArgs?.values[0];

    return (
      item.name === "setValuesBulk" &&
      first instanceof ParsedEnvSpecFunctionCall &&
      first.name === "infisicalBulk"
    );
  });

  const direct = file.configItems.some((item) => resolvesSecret(item.value));
  const imports = header.some((item) => item.name === "import");

  if (!registered && !initializers.length && !bulk.length && !direct) {
    return imports ? "import" : null;
  }

  const initialized = initializers.some((item) =>
    ["projectId", "environment"].every((key) =>
      item.bareFnArgs?.values.some(
        (arg) =>
          arg instanceof ParsedEnvSpecKeyValuePair &&
          arg.key === key &&
          (!(arg.value instanceof ParsedEnvSpecStaticValue) ||
            NonEmpty.safeParse(arg.value.value).success),
      ),
    ),
  );

  const enabled = bulk.some(
    (item) =>
      !item.bareFnArgs?.values.some(
        (arg) =>
          arg instanceof ParsedEnvSpecKeyValuePair &&
          arg.key === "enabled" &&
          arg.value instanceof ParsedEnvSpecStaticValue &&
          arg.value.value === false,
      ),
  );

  return {
    credentials: credentialPolicy(file),
    registered,
    versioned,
    initialized,
    resolves: direct || enabled,
    imports,
  };
}

function inputs(snapshot: RepoSnapshot) {
  const manifests = new Map<string, Package>();
  const schemas = new Map<string, SchemaFacts>();
  const imports = new Set<string>();
  const unavailable = new Set<string>();

  for (const path of snapshot.tree?.paths ?? []) {
    if (isPackageManifestPath(path)) {
      const file = readConfigFile(snapshot, path, "json");

      const manifest =
        file.status === "available" ? Manifest.safeParse(file.value).data : undefined;

      if (manifest) {
        manifests.set(path, manifest);
      } else {
        unavailable.add(path);
      }
    } else if (isEnvSchemaPath(path)) {
      const file = readTextFile(snapshot, path);

      if (file.status !== "available") {
        unavailable.add(path);
        continue;
      }

      try {
        const facts = schemaFacts(file.value);

        if (facts === "import") {
          imports.add(path);
        } else if (facts) {
          schemas.set(path, facts);
        }
      } catch {
        // Parser errors can include source text, so they must never become diagnostics.
        unavailable.add(path);
      }
    }
  }

  return { manifests, schemas, imports, unavailable };
}

/** varlock.loadPath names either a directory or the schema file itself. */
function loadedSchema(directory: string, loadPath: string): string | null {
  return resolvePath(directory, isEnvSchemaPath(loadPath) ? loadPath : `${loadPath}/.env.schema`);
}

const ENTRY_POINT = /^(?:dev|start|deploy|preview|storybook|android|ios|web)(?::|$)/u;

const INFISICAL_RUN =
  /^\s*(?:exec\s+)?(?:pnpm\s+exec\s+)?infisical\s+run\s+(?:[^\s]+\s+)*?--\s+[\w./]/u;

function entryPoints(pkg: Package): string[] {
  return Object.entries(pkg.scripts ?? {})
    .filter(([name]) => ENTRY_POINT.test(name))
    .map(([, script]) => script);
}

function usesProvider(pkg: Package): boolean {
  return (
    declares(pkg, PLUGIN) ||
    entryPoints(pkg).some((script) => invokesShellCommand(script, INFISICAL_RUN))
  );
}

export function usesInfisical(snapshot: RepoSnapshot): boolean | "unknown" {
  const { schemas, manifests, unavailable } = inputs(snapshot);

  if (schemas.size || [...manifests.values()].some(usesProvider)) {
    return true;
  }

  return !snapshot.tree || snapshot.tree.truncated || unavailable.size ? "unknown" : false;
}

const RUN =
  /^\s*(?:[A-Za-z_]\w*=[\w./:-]+\s+)*(?:exec\s+)?(?:(?:pnpm|yarn)\s+exec\s+|npm\s+exec\s+--\s+|bun\s+x\s+)?varlock\s+run\s+(?:(?:--inject(?:=|\s+)vars|--no-redact-stdout)\s+)*--\s+(?!(?:echo|printf|true|false|exit)(?:\s|$))[\w./]/u;

const DIRECT =
  /^(?:portless run )?(?:vite|(?:cf|next|nuxt|astro) (?:dev|deploy)|expo start)(?: |$)/u;

function checkWiring(path: string, packages: Package[]): CheckOutcome {
  const scripts = packages.flatMap(entryPoints);

  if (!scripts.length || scripts.some((script) => invokesShellCommand(script, RUN))) {
    return { state: "pass" };
  }

  return scripts.every(
    (script) => DIRECT.test(script.trim()) || invokesShellCommand(script, INFISICAL_RUN),
  )
    ? {
        state: "fail",
        path,
        detail: "Wrap a development or deployment command in varlock run -- <command>.",
      }
    : { state: "unknown", path, detail: "Review custom entry points for a Varlock run command." };
}

function checkSchema(
  path: string,
  facts: SchemaFacts,
  evidence: ReturnType<typeof inputs>,
): CheckOutcome {
  if (!facts.registered || !facts.initialized || !facts.resolves) {
    if (facts.imports) {
      return { state: "unknown", path, detail: "Review imported Varlock configuration." };
    }

    return {
      state: "fail",
      path,
      detail: !facts.registered
        ? "Register @plugin(@varlock/infisical-plugin) in the schema header."
        : !facts.initialized
          ? "Initialize @initInfisical with projectId and environment in the schema header."
          : "Resolve secrets through infisical() or @setValuesBulk(infisicalBulk()).",
    };
  }

  if (facts.credentials) {
    return { ...facts.credentials, path };
  }

  const ancestors: Package[] = [];
  let directory = parentPath(path);
  let owner: string | undefined;

  for (;;) {
    const candidate = joinPath(directory, "package.json");
    const manifest = evidence.manifests.get(candidate);

    if (evidence.unavailable.has(candidate)) {
      return { state: "unknown", path: candidate, detail: "Package manifest unavailable." };
    }

    if (manifest) {
      owner ??= candidate;
      ancestors.push(manifest);
    }

    if (directory === ".") {
      break;
    }

    directory = parentPath(directory);
  }

  if (!owner) {
    return facts.versioned
      ? { state: "pass" }
      : {
          state: "fail",
          path,
          detail: "Pin the standalone Infisical plugin version or install it locally.",
        };
  }

  const missing = ["varlock", PLUGIN].filter(
    (name) => !ancestors.some((pkg) => declares(pkg, name)),
  );

  if (missing.length) {
    return {
      state: "fail",
      path: owner,
      detail: `Declare local dependencies for ${missing.join(" and ")}.`,
    };
  }

  const consumers = [...evidence.manifests].filter(([manifestPath, pkg]) => {
    const loadPath = pkg.varlock?.loadPath;

    return loadPath
      ? loadedSchema(parentPath(manifestPath), loadPath) === path
      : manifestPath === owner && parentPath(owner) === parentPath(path);
  });

  return checkWiring(
    owner,
    consumers.map(([, pkg]) => pkg),
  );
}

export function inspectInfisicalVarlock(snapshot: RepoSnapshot): CheckOutcome {
  if (!snapshot.tree || snapshot.tree.truncated) {
    return { state: "unknown", detail: "A complete repository tree is required." };
  }

  const evidence = inputs(snapshot);
  const issues = [...evidence.schemas].map(([path, facts]) => checkSchema(path, facts, evidence));
  const issue = firstNonPassing(issues);

  if (issue) {
    return issue;
  }

  const unreadable = evidence.unavailable.values().next().value;

  if (unreadable) {
    return {
      state: "unknown",
      path: unreadable,
      detail: "The package manifest or schema could not be read.",
    };
  }

  for (const [manifestPath, pkg] of evidence.manifests) {
    if (!usesProvider(pkg)) {
      continue;
    }

    const directory = parentPath(manifestPath);
    const loadPath = pkg.varlock?.loadPath;

    const expected = loadPath
      ? loadedSchema(directory, loadPath)
      : joinPath(directory, ".env.schema");

    if (!expected) {
      return { state: "unknown", path: manifestPath, detail: "Review the Varlock load path." };
    }

    const related = [...evidence.schemas.keys()].some((schema) =>
      loadPath
        ? schema === expected
        : schema.startsWith(joinPath(directory, "")) ||
          manifestPath.startsWith(joinPath(parentPath(schema), "")),
    );

    if (!related && evidence.imports.has(expected)) {
      return { state: "unknown", path: expected, detail: "Review imported Varlock configuration." };
    }

    if (!related) {
      return {
        state: "fail",
        path: expected,
        pathMissing: !snapshot.tree.paths.has(expected),
        detail: "Declare the Infisical plugin and its resolvers in a tracked .env.schema.",
      };
    }
  }

  if (!evidence.schemas.size) {
    return { state: "fail", detail: "No Infisical-backed Varlock schema found." };
  }

  return {
    state: "pass",
    detail: `Verified Infisical declarations in ${evidence.schemas.size} Varlock ${evidence.schemas.size === 1 ? "schema" : "schemas"}.`,
  };
}
