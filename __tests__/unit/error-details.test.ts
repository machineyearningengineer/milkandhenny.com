import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { Redis } from "@upstash/redis";
import Stripe from "stripe";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BestDressedOperationError } from "@/features/best-dressed/best-dressed-service.server";
import { StaffAccessOperationError } from "@/features/event-scoring/staff-access-errors.server";
import { EventsOperationError } from "@/features/events/events-errors.server";
import { EventsRealtimeError } from "@/features/events/events-resources.server";
import { AlbumOperationError } from "@/features/media/album-operations-service.server";
import { MediaMaintenanceError } from "@/features/system/media-maintenance-service.server";
import { MediaWorkerError } from "@/features/system/media-worker-runtime.server";
import { PitchesOperationError } from "@/features/things/pitches/pitches-errors.server";
import { GamePoolOperationError } from "@/features/things/pool/game-pool-operations-service.server";
import { MultiplayerOperationError } from "@/features/things/shared/multiplayer-errors.server";
import { TransferMediaOperationError } from "@/features/transfers/transfer-media-operations-service.server";
import { TransferOperationError } from "@/features/transfers/transfer-operations-service.server";
import { WordMediaOperationError } from "@/features/words/word-media-service.server";
import { WordOperationError } from "@/features/words/word-operations-service.server";
import { cleanErrorText } from "@/lib/platform/error-details.server";
import { log } from "@/lib/platform/logger.server";
import { __migrationsForTesting } from "@/lib/platform/migrations.server";
import { InfrastructureError } from "@/lib/platform/provider-services.server";
import { ScheduledJobError } from "@/lib/platform/scheduled-jobs.server";

let server: Server | undefined;

async function serve(handler: RequestListener): Promise<string> {
  const listening = createServer(handler);
  server = listening;
  await new Promise<void>((resolve) => listening.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(listening.address() as AddressInfo).port}`;
}

/** The exact line a log collector receives. */
function loggedLine(error: unknown): string {
  const output = vi.spyOn(console, "error").mockImplementation(() => undefined);
  log.error("test", "Failed", {}, error);
  const line = String(output.mock.lastCall?.[0]);
  output.mockRestore();
  return line;
}

function loggedError(error: unknown): { message: string; stack?: string } {
  return (JSON.parse(loggedLine(error)) as { error: { message: string; stack?: string } }).error;
}

const wrapped = (cause: unknown) =>
  new MediaMaintenanceError({
    cause: new InfrastructureError({ cause, operation: "list", provider: "r2" }),
    operation: "word_media",
  });

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.resetModules();
  if (server) await new Promise((resolve) => server?.close(resolve));
  server = undefined;
});

describe("logged error reasons", () => {
  const cause = new Error("bucket is missing");
  const failure = {
    cause,
    classification: "defect",
    operation: "cleanup",
    outcome: "known",
    retryable: false,
  } as const;

  it.each([
    new AlbumOperationError({ cause, message: "Album failed", operation: "cleanup" }),
    new BestDressedOperationError({ cause, operation: "cleanup" }),
    new EventsOperationError({ ...failure, domain: "tickets" }),
    new EventsRealtimeError({ cause, operation: "cleanup" }),
    new GamePoolOperationError({ cause, operation: "cleanup" }),
    new InfrastructureError({ cause, operation: "cleanup", provider: "r2" }),
    new MediaMaintenanceError({ cause, operation: "cleanup" }),
    new MediaWorkerError({ cause, operation: "cleanup" }),
    new MultiplayerOperationError({ ...failure, game: "centre" }),
    new PitchesOperationError(failure),
    new ScheduledJobError({ cause, jobKey: "daily", operation: "finish" }),
    new StaffAccessOperationError(failure),
    new TransferMediaOperationError({ cause, operation: "cleanup" }),
    new TransferOperationError({ cause, operation: "cleanup" }),
    new WordMediaOperationError({ cause, operation: "finalize" }),
    new WordOperationError({ cause, message: "Word failed", operation: "save" }),
  ])("names the operation and the reason behind $name", (error) => {
    const logged = loggedError(error);
    expect(logged.message).toContain(error.name);
    expect(logged.message).toContain(error.operation);
    expect(logged.message).toMatch(/: bucket is missing$/);
    expect(logged.stack).toContain("Caused by: bucket is missing\n    at ");
  });

  it("reports a storage 404 through two wrappers", async () => {
    const endpoint = await serve((_request, response) => response.writeHead(404).end());
    const client = new S3Client({
      credentials: { accessKeyId: "id", secretAccessKey: "key" },
      endpoint,
      forcePathStyle: true,
      region: "auto",
    });
    const error = await client
      .send(new ListObjectsV2Command({ Bucket: "private" }))
      .catch((reason: unknown) => reason);

    expect(loggedError(wrapped(error)).message).toBe(
      "MediaMaintenanceError (word_media): InfrastructureError (r2.list): NotFound (404): UnknownError",
    );
  });

  it("follows a connection failure that has no cause or message of its own", () => {
    const refused = Object.assign(
      new AggregateError([new Error("connect ECONNREFUSED ::1:5432")]),
      {
        code: "ECONNREFUSED",
      },
    );
    expect(loggedError(refused).message).toBe(
      "AggregateError (ECONNREFUSED): connect ECONNREFUSED ::1:5432",
    );
    const stripe = new Stripe.errors.StripeConnectionError({
      message: "Connection failed",
      type: "api_error",
      detail: new Error("socket hang up"),
    } as never);
    expect(loggedError(stripe).message).toMatch(/Connection failed: socket hang up$/);
  });

  it("keeps an ordinary message and its stack", () => {
    const logged = loggedError(new Error('duplicate key violates unique constraint "events_pkey"'));
    expect(logged.message).toBe('duplicate key violates unique constraint "events_pkey"');
    expect(logged.stack).toMatch(/error-details\.test\.ts:\d+:\d+/);
  });

  it("keeps the name of every migration", () => {
    const migrations = __migrationsForTesting();
    expect(migrations.length).toBeGreaterThan(100);
    for (const { id } of migrations) {
      const message = `Applied migration checksum mismatch: ${id}`;
      expect(loggedError(new Error(message)).message).toBe(message);
    }
  });

  it.each([
    "Missing authorization: the worker role lacks access to bucket",
    "Invalid token: expired at noon",
    "Invalid token: expired",
    "R2_PRIVATE_ACCESS_KEY is not configured",
    "Unknown command play_again_with_everyone",
  ])("keeps the reason in %s", (message) => {
    expect(loggedError(new Error(message)).message).toBe(message);
  });

  it.each([
    "ERR_HTTP2_STREAM_CANCEL",
    "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION",
    "0122_word_media_scope_reconciliation",
  ])("keeps the code %s, but not the same shape as a secret", (code) => {
    expect(loggedError(Object.assign(new Error("closed"), { code })).message).toBe(
      `Error (${code}): closed`,
    );
    for (const label of ["token=", "password: ", "Authorization: ", '"secret":"']) {
      expect(cleanErrorText(`rejected ${label}${code}`)).not.toContain(code);
    }
  });

  it("leaves no part of a value that crosses the length limit", () => {
    const address = "guest.name@example.co.uk";
    for (let length = 19_970; length <= 20_000; length += 1) {
      const text = `https://example.com/?q=${"x".repeat(length - 24)} ${address} ${"y ".repeat(50)}`;
      expect(cleanErrorText(text)).not.toContain("guest");
    }
    const value = `invalid input syntax for type uuid: "sam jones ${"z ".repeat(15_000)}"`;
    expect(cleanErrorText(value)).not.toContain("sam");
  });

  it("stops at circular causes", () => {
    const first = new Error("first");
    const second = new Error("second", { cause: first });
    first.cause = second;
    expect(loggedError(first).message).toBe("first: second");
  });

  it("limits long messages and long chains", () => {
    let error = new Error("innermost ".repeat(10_000));
    for (let depth = 0; depth < 50; depth += 1) {
      error = new Error("wrapper text ".repeat(10_000), { cause: error });
    }
    expect(loggedLine(error).length).toBeLessThan(25_000);
  });

  it("accepts causes that are not errors", () => {
    const throwing = {
      get message() {
        throw new Error("getter failed");
      },
    };
    expect(loggedError(new Error("outer", { cause: "plain text" })).message).toBe(
      "outer: plain text",
    );
    expect(loggedError(new Error("outer", { cause: null })).message).toBe("outer");
    expect(loggedError(new Error("outer", { cause: { row: "guest@example.com" } })).message).toBe(
      "outer: Error",
    );
    expect(loggedError(new Error("outer", { cause: throwing })).message).toBe(
      "outer: Unreadable error",
    );
    const unreadableCause = Object.defineProperty(new Error("outer"), "cause", {
      get() {
        throw new Error("getter failed");
      },
    });
    expect(loggedError(unreadableCause).message).toBe("outer: Unreadable error");
  });

  it("prints the reason in development too", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.resetModules();
    const { log: devLog } = await import("@/lib/platform/logger.server");
    const output = vi.spyOn(console, "error").mockImplementation(() => undefined);
    devLog.error("test", "Failed", {}, wrapped(new Error("bucket is missing")));
    expect(String(output.mock.lastCall?.[0])).toContain("bucket is missing");
    output.mockRestore();
  });
});

describe("private data in nested errors", () => {
  const email = "guest.name+vip@example.co.uk";
  const token = "Zk3vQ9xR7tLm2WcY8bNs5HdJ";

  it("leaves out the command a Redis provider repeats", async () => {
    const url = await serve((_request, response) => {
      response.writeHead(400, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "ERR max requests limit exceeded" }));
    });
    const redis = new Redis({ url, token: "rest-token", retry: false });
    const error = await redis.set(`session:${email}`, "4821").catch((reason: unknown) => reason);
    expect(String(error)).toContain(email);

    const line = loggedLine(wrapped(error));
    expect(line).toContain("ERR max requests limit exceeded");
    expect(line).not.toContain(email);
    expect(line).not.toContain("4821");
  });

  it("leaves out rows, parameters, requests and headers held beside the message", () => {
    const line = loggedLine(
      wrapped(
        Object.assign(new Error('duplicate key violates unique constraint "people_email_key"'), {
          code: "23505",
          command: { args: [email] },
          detail: `Key (email)=(${email}) already exists.`,
          headers: { authorization: token },
          parameters: [email, token],
          raw: { payment_method: { billing_details: { email } } },
          where: token,
        }),
      ),
    );
    expect(line).toContain("23505");
    expect(line).toContain("people_email_key");
    expect(line).not.toContain(email);
    expect(line).not.toContain(token);
  });

  const parseMessage = (text: string) => {
    try {
      JSON.parse(text);
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error("Expected invalid JSON");
  };

  it.each([
    ["an address", `No mailbox for <${email}>`, email],
    ["an encoded address", "GET /people/guest%40example.com failed", "guest%40example.com"],
    ["a signed link", `GET https://cdn.example.com/a.jpg?X-Amz-Signature=abc&e=1 failed`, "abc"],
    ["a database login", "bad url postgres://app:p#ss@db.internal/app", "p#ss"],
    ["a link with a token in its path", `GET https://example.com/access/${token} failed`, token],
    ["a bearer token", "sent Authorization: Bearer abc.def", "abc.def"],
    ["a cookie", "sent Cookie: a=one; session=two", "two"],
    ["a cookie that starts with a reason word", "sent Cookie: the abc; session=two", "two"],
    ["a named secret", 'rejected {"password":"hunter two"}', "hunter two"],
    ["an escaped named secret", String.raw`rejected {\"password\":\"hunter two\"}`, "two"],
    ["a quoted secret with a quote in it", String.raw`rejected {"password":"hun\"ter two"}`, "two"],
    ["a list of secrets", 'rejected {"token": ["abc123", "def456"]}', "def456"],
    ["a list of cookies", 'sent "cookie": [\n  "sid=abc123def"\n]', "abc123def"],
    ["an authorization value after a reason word", "authorization: the-key", "the-key"],
    ["a payment key", "Invalid API Key provided: sk_live_abc123", "sk_live_abc123"],
    ["a payment client secret", "used pi_3Nabc_secret_Xyz789abcdef", "Xyz789abcdef"],
    ["a session id", "unknown session 0b8c2f64-1c1d-4f0e-9d55-0a1b2c3d4e5f", "0b8c2f64"],
    ["a query value", 'invalid input syntax for type uuid: "sam jones"', "sam jones"],
    ["parsed text", parseMessage("sam's note"), "sam's note"],
    ["part of a long parsed text", parseMessage(`{"note": sam's ${"long ".repeat(20)}}`), "sam's"],
  ])("removes %s at every level, including stacks", (_label, message, secret) => {
    expect(message).toContain(secret);
    const line = loggedLine(new Error(message, { cause: wrapped(new Error(message)) }));
    expect(line).not.toContain(secret);
    expect(line).toContain("[removed]");
    expect(line).toContain("InfrastructureError (r2.list)");
  });

  it.each(["award", "drp", "mah", "nte", "ord", "play", "scn", "tex", "vt", "wal"])(
    "removes a %s_ token that has no digits",
    (prefix) => {
      const link = `${prefix}_QhZkvRtLmWcYbNsH`;
      expect(loggedError(new Error(`GET /open/${link} failed`)).message).toBe(
        "GET /open/[removed] failed",
      );
    },
  );

  it("removes private data before shortening", () => {
    const line = loggedLine(new Error(`${"x ".repeat(490)}${email} ${"y ".repeat(50)}`));
    expect(line).not.toContain("guest.name");
  });
});
