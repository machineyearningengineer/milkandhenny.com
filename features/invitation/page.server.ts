/** What every hand-made page here is served with. */

/** Remembers which of the five someone was dealt, so coming back is the same invitation. */
export const DESIGN_COOKIE = "mh-invitation";

export function cookie(request: Request, name: string): string | undefined {
  for (const part of request.headers.get("cookie")?.split(";") ?? []) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}

export function fill(page: string, values: Record<string, string>): string {
  // A function replacement, so "$&" in a value is never treated as a pattern.
  return page.replace(/\{\{([a-z]+)\}\}/g, (whole, key: string) => values[key] ?? whole);
}

export const html = (body: string, headers: Record<string, string> = {}) =>
  new Response(body, {
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Type": "text/html; charset=utf-8",
      Vary: "Cookie",
      ...headers,
    },
  });
