import {
  ConfigValueSchema,
  isConfigObject,
  type ConfigDocument,
  type ConfigValue,
} from "./config-value";
import type { CheckOutcome } from "./checks/result";
import type { RepoSnapshot } from "./snapshot";
import { parseYaml } from "./yaml";
import { z } from "zod";

const FileText = z.string();

const FileError = z.object({ error: z.string() });

interface MissingRead {
  status: "missing";
}

interface UnavailableRead {
  status: "unavailable";
  detail: string;
}

export type ReadResult<T> = { status: "available"; value: T } | MissingRead | UnavailableRead;

type Format = "json" | "yaml";

interface ParsedFile {
  source: string;
  result: ReadResult<ConfigValue>;
}

interface ConfigCache {
  files: Map<string, ParsedFile>;
  characters: number;
}

// Parsed objects can be much larger than their source. Budget one maximum-sized
// ASCII file per snapshot, and still evaluate every file beyond that budget.
const MAX_CACHED_CHARACTERS = 512 * 1024;

// Share only within a snapshot. A later evaluation may see different files or permissions.
const parsedFiles = new WeakMap<RepoSnapshot, ConfigCache>();

/** Only a complete tree can prove a file is missing. */
export function readTextFile(snapshot: RepoSnapshot, path: string): ReadResult<string> {
  const value = snapshot.files.get(path);

  if (value !== undefined) {
    const text = FileText.safeParse(value);

    return text.success
      ? { status: "available", value: text.data }
      : { status: "unavailable", detail: FileError.parse(value).error };
  }

  if (!snapshot.tree || snapshot.tree.truncated || snapshot.tree.paths.has(path)) {
    return {
      status: "unavailable",
      detail: `${path} could not be read at the evaluated commit.`,
    };
  }

  return { status: "missing" };
}

function parseFile(source: string, path: string, format: Format): ReadResult<ConfigValue> {
  try {
    const value =
      format === "json" ? ConfigValueSchema.parse(JSON.parse(source)) : parseYaml(source);

    return { status: "available", value };
  } catch (error) {
    return {
      status: "unavailable",
      detail: `Could not parse ${path}: ${error instanceof Error ? error.message : `invalid ${format}`}`,
    };
  }
}

function cachedParse(
  snapshot: RepoSnapshot,
  path: string,
  format: Format,
  source: string,
): ReadResult<ConfigValue> {
  const cache = parsedFiles.get(snapshot) ?? {
    files: new Map<string, ParsedFile>(),
    characters: 0,
  };

  const key = `${format}:${path}`;
  const cached = cache.files.get(key);

  if (cached?.source === source) {
    return cached.result;
  }

  const result = parseFile(source, path, format);
  const characters = cache.characters - (cached?.source.length ?? 0) + source.length;

  if (characters <= MAX_CACHED_CHARACTERS) {
    cache.files.set(key, { source, result });
    cache.characters = characters;
    parsedFiles.set(snapshot, cache);
  }

  return result;
}

export function readConfigFile(
  snapshot: RepoSnapshot,
  path: string,
  format: Format,
): ReadResult<ConfigValue> {
  const file = readTextFile(snapshot, path);

  return file.status === "available" ? cachedParse(snapshot, path, format, file.value) : file;
}

/** A missing file fails the check; an unreadable one leaves it unknown. */
export function unreadableOutcome(
  file: MissingRead | UnavailableRead,
  path: string,
  missingDetail: string,
): CheckOutcome {
  return file.status === "missing"
    ? { state: "fail", path, detail: missingDetail }
    : { state: "unknown", path, detail: file.detail };
}

export function readYamlObject(
  snapshot: RepoSnapshot,
  path: string,
  invalidDetail: string,
): ReadResult<ConfigDocument> {
  const file = readTextFile(snapshot, path);

  if (file.status !== "available") {
    return file;
  }

  const parsed = cachedParse(snapshot, path, "yaml", file.value);

  return parsed.status === "available" && isConfigObject(parsed.value)
    ? { status: "available", value: parsed.value }
    : { status: "unavailable", detail: invalidDetail };
}
