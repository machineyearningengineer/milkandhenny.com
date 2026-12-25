const MAX_CAUSES = 5;
const MAX_TEXT = 1_000;
const MAX_FRAMES = 10;
/** Bounds the pattern matching when a provider echoes a whole request or response. */
const MAX_SCANNED = 20_000;

const REMOVED = "[removed]";

/** "Invalid token: expired at noon" gives a reason, not a token. */
const REASON = String.raw`\s(?:the|this|it|is|was|has|not|no|expired|missing|invalid|required|revoked|malformed|unknown)(?:\s[a-z]+\b|[.,;]?\s*$)`;

const HEADER = new RegExp(
  String.raw`\b((?:set-)?cookie|authorization)(\\{0,8}["']?\s{0,5}[:=])(?!${REASON})(?:\s{0,5}\[[^\]]*)?.*`,
  "gi",
);

/** The value is a list, a quoted text whose quotes may themselves be escaped, or one word. */
const NAMED_SECRET = new RegExp(
  String.raw`([\w-]{0,40}(?:password|secret|token|signature|credential|api[-_]?key|access[-_]?key)[\w-]{0,40}\\{0,8}["']?\s{0,5}[:=])(?!${REASON})\s{0,5}(?:\[[^\]]*\]?|(\\{0,8}["'])[\s\S]*?(?:(?<!\\)\2|$)|[^\s,;&]+)`,
  "gi",
);

function cleanUrl(url: string): string {
  return url.replace(/:\/\/.*@/, `://${REMOVED}@`).replace(/[?#].*$/, `?${REMOVED}`);
}

/** Stops between words, so half an address or token cannot slip past the patterns. */
function limitScan(text: string): string {
  if (text.length <= MAX_SCANNED) return text;
  const head = text.slice(0, MAX_SCANNED);
  return `${head.slice(0, Math.max(head.lastIndexOf(" "), head.lastIndexOf("\n")) + 1)}…`;
}

/**
 * Providers quote the request that failed, so an error message can carry an address, a session
 * token, a signed URL or a query value. Keep the reason and drop the quoted data.
 */
export function cleanErrorText(text: string): string {
  const scanned = limitScan(text);
  return (
    // JSON.parse quotes the input. The check keeps a long run of quotes from being slow.
    (
      /"(?:\.{3})? is not valid JSON/.test(scanned)
        ? scanned.replace(/"[\s\S]*"(?:\.{3})? is not valid JSON/, `${REMOVED} is not valid JSON`)
        : scanned
    )
      // Upstash appends the command with its arguments, or the start of the response.
      .replace(/\b(command was|parse response body): [\s\S]*/, `$1: ${REMOVED}`)
      // Postgres quotes the value it could not read.
      .replace(/(invalid input (?:syntax|value) for [^:]{1,100}: )"[\s\S]*/i, `$1${REMOVED}`)
      .replace(/\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s"'<>]+/gi, cleanUrl)
      .replace(HEADER, `$1$2 ${REMOVED}`)
      .replace(/\b(bearer|basic)\s{1,5}[\w.~+/=-]{8,}/gi, `$1 ${REMOVED}`)
      .replace(NAMED_SECRET, `$1 ${REMOVED}`)
      .replace(/[^\s@<>"'(),:;=]{1,64}(?:@|%40)[a-z0-9.-]{1,253}\.[a-z]{2,24}/gi, REMOVED)
      .replace(/\b(?:sk|rk|pk|whsec)_[\w*]+/g, REMOVED)
      // This app's own links and tickets. All-lower-case names such as `play_again` stay.
      .replace(
        /\b(?:award|drp|mah|nte|ord|play|scn|tex|vt|wal)_(?=[\w-]{0,60}[A-Z\d-])[\w-]{12,}/g,
        REMOVED,
      )
      // Anything long, unbroken and numbered: access tokens, session ids, hashes. Migration ids
      // stay, and so do capital names such as ERR_HTTP2_STREAM_CANCEL: they say what to fix.
      .replace(
        /(?<![\w-])(?!(?:\d{4}_[a-z]+\d?(?:_[a-z]+\d?)*|[A-Z][A-Z\d]*(?:_[A-Z\d]+)+)(?![\w-]))(?=[\w-]*\d)[\w-]{20,}/g,
        REMOVED,
      )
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
  const seen = new Set<unknown>();
  const reasons: string[] = [];
  const stacks: string[] = [];
  try {
    let current = error;
    while (reasons.length <= MAX_CAUSES && !seen.has(current)) {
      seen.add(current);
      const text = shorten(errorText(current));
      reasons.push(text);
      const frames = stackFrames(current);
      if (frames.length > 0) stacks.push([text, ...frames].join("\n"));
      current = innerError(current);
      if (current === undefined || current === null) break;
    }
  } catch {
    // A failing getter must not turn a log line into a second failure, or hide the outer reasons.
    reasons.push("Unreadable error");
  }
  return {
    message: reasons.join(": "),
    ...(stacks.length > 0 ? { stack: stacks.join("\nCaused by: ") } : {}),
  };
}
