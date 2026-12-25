const MAX_CAUSES = 5;
const MAX_TEXT = 1_000;
const MAX_FRAMES = 10;
/** Bounds the pattern matching when a provider echoes a whole request or response. */
const MAX_SCANNED = 20_000;

const REMOVED = "[removed]";

function cleanUrl(url: string): string {
  return url.replace(/:\/\/.*@/, `://${REMOVED}@`).replace(/[?#].*$/, `?${REMOVED}`);
}

/**
 * Providers quote the request that failed, so an error message can carry an address, a session
 * token, a signed URL or a query value. Keep the reason and drop the quoted data.
 */
export function cleanErrorText(text: string): string {
  return (
    text
      .slice(0, MAX_SCANNED)
      // Upstash appends the command with its arguments, or the start of the response.
      .replace(/\b(command was|parse response body): [\s\S]*/, `$1: ${REMOVED}`)
      // JSON.parse quotes the input. Postgres quotes the value it could not read.
      .replace(/"[\s\S]*"(?:\.{3})? is not valid JSON/, `${REMOVED} is not valid JSON`)
      .replace(/(invalid input (?:syntax|value) for [^:]{1,100}: )"[\s\S]*"/i, `$1${REMOVED}`)
      .replace(/\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s"'<>]+/gi, cleanUrl)
      .replace(/\b((?:set-)?cookie|authorization)(["']?\s{0,5}[:=]).*/gi, `$1$2 ${REMOVED}`)
      .replace(/\b(bearer|basic)\s{1,5}[\w.~+/=-]{8,}/gi, `$1 ${REMOVED}`)
      .replace(
        /([\w-]{0,40}(?:password|secret|token|signature|credential|api[-_]?key|access[-_]?key)[\w-]{0,40}["']?\s{0,5}[:=]\s{0,5})(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi,
        `$1${REMOVED}`,
      )
      .replace(/[^\s@<>"'(),:;=]{1,64}(?:@|%40)[a-z0-9.-]{1,253}\.[a-z]{2,24}/gi, REMOVED)
      .replace(/\b(?:sk|rk|pk|whsec)_[\w*]+/g, REMOVED)
      // Anything long, unbroken and numbered: access tokens, session ids, hashes.
      .replace(/(?<![\w-])(?=[\w-]*\d)[\w-]{20,}/g, REMOVED)
  );
}

function property(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function firstText(...values: unknown[]): string | undefined {
  const found = values.find(
    (value) => (typeof value === "string" && value !== "") || typeof value === "number",
  );
  return found === undefined ? undefined : String(found);
}

function shorten(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

/** Reads named fields only. Provider errors also hold requests, headers and row values. */
function errorText(error: unknown): string {
  if (typeof error !== "object" || error === null) return cleanErrorText(String(error));
  const name = firstText(property(error, "name")) ?? "Error";
  const details = [
    [property(error, "provider"), property(error, "operation")].filter(Boolean).join("."),
    firstText(
      property(error, "code"),
      property(error, "statusCode"),
      property(property(error, "$metadata"), "httpStatusCode"),
    ),
  ].filter(Boolean);
  const label = cleanErrorText(`${name}${details.length > 0 ? ` (${details.join(", ")})` : ""}`);
  const message = cleanErrorText(firstText(property(error, "message")) ?? "");
  return !message ? label : label === "Error" ? message : `${label}: ${message}`;
}

/** The first line of a stack repeats the raw message, so only its frames are kept. */
function stackFrames(error: unknown): string[] {
  const stack = property(error, "stack");
  if (typeof stack !== "string") return [];
  const message = String(property(error, "message") ?? "");
  const start = stack.indexOf(message);
  return stack
    .slice(start < 0 ? 0 : start + message.length)
    .split("\n")
    .filter((line) => /^ {4}at /.test(line))
    .slice(0, MAX_FRAMES);
}

/** Wrappers use `cause`, Stripe connection errors use `detail`, a failed dual-stack connect `errors`. */
function innerError(error: unknown): unknown {
  const detail = property(error, "detail");
  const errors = property(error, "errors");
  return (
    property(error, "cause") ??
    (detail instanceof Error ? detail : undefined) ??
    (Array.isArray(errors) ? errors[0] : undefined)
  );
}

/** One readable line and stack for an error and everything it wraps, safe to log. */
export function describeError(error: unknown): { message: string; stack?: string } {
  try {
    const seen = new Set<unknown>();
    const reasons: string[] = [];
    const stacks: string[] = [];
    let current = error;
    while (reasons.length <= MAX_CAUSES && !seen.has(current)) {
      seen.add(current);
      const text = shorten(errorText(current));
      const frames = stackFrames(current);
      reasons.push(text);
      if (frames.length > 0) stacks.push([text, ...frames].join("\n"));
      current = innerError(current);
      if (current === undefined || current === null) break;
    }
    return {
      message: reasons.join(": "),
      ...(stacks.length > 0 ? { stack: stacks.join("\nCaused by: ") } : {}),
    };
  } catch {
    // A failing getter must not turn a log line into a second failure.
    return { message: "Unreadable error" };
  }
}
