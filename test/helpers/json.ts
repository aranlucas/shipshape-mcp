import { z } from "zod";

const JsonValueSchema = z.json();

export type JsonValue = z.infer<typeof JsonValueSchema>;

export async function parseJson(response: Response): Promise<JsonValue> {
  return JsonValueSchema.parse(await response.json());
}

/** A JSON response whose `url` is set, as Octokit reads it from the fetch result. */
export function jsonResponse(url: URL, body: JsonValue, init: ResponseInit = {}): Response {
  const response = Response.json(body, init);
  Object.defineProperty(response, "url", { value: url.toString() });

  return response;
}
