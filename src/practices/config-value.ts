import { z } from "zod";

export const ConfigValueSchema = z.json();

export type ConfigValue = z.infer<typeof ConfigValueSchema>;

export const ConfigObjectSchema = z.record(z.string(), ConfigValueSchema);

export type ConfigDocument = z.infer<typeof ConfigObjectSchema>;

/** Descendants of a validated ConfigValue already passed recursive JSON validation. */
export function isConfigObject(value: ConfigValue | undefined): value is ConfigDocument {
  return z.util.isPlainObject(value);
}

export function isConfigObjectMap(
  value: ConfigValue | undefined,
): value is Record<string, ConfigDocument> {
  return isConfigObject(value) && Object.values(value).every(isConfigObject);
}

export function configObject(value: ConfigValue | undefined): ConfigDocument {
  return isConfigObject(value) ? value : {};
}

export type LocatedValue = { present: true; value: ConfigValue } | { present: false };

export function locateConfigValue(root: ConfigValue, path: string): LocatedValue {
  let current = root;

  for (const segment of path.split(".")) {
    if (!isConfigObject(current) && !Array.isArray(current)) {
      return { present: false };
    }

    if (Array.isArray(current) && segment === "length") {
      current = current.length;
      continue;
    }

    const entry = Object.entries<ConfigValue>(current).find(([key]) => key === segment);

    if (!entry) {
      return { present: false };
    }

    current = entry[1];
  }

  return { present: true, value: current };
}
