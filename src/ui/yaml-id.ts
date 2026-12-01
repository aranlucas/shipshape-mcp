import { parseDocument } from "yaml";
import { z } from "zod";

export function yamlId(yaml: string): string | null {
  const document = parseDocument(yaml);

  if (document.errors.length > 0) {
    return null;
  }

  try {
    return (
      z
        .object({
          id: z
            .string()
            .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
            .max(64),
        })
        .safeParse(document.toJS({ maxAliasCount: 20 })).data?.id ?? null
    );
  } catch {
    return null;
  }
}
