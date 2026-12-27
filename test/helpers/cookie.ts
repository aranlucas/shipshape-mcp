export function cookie(response: Response, name: string): string {
  const value = new RegExp(`${name}=([^;,]+)`, "u").exec(
    response.headers.get("Set-Cookie") ?? "",
  )?.[1];

  if (!value) {
    throw new Error(`Missing ${name} cookie`);
  }

  return value;
}
