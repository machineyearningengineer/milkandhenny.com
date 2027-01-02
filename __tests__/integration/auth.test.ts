import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
type NextRequest = Request;
const RealNextRequest = Request;

/**
 * Auth integration tests.
 *
 * Notes:
 * - We use a lightweight request mock and cast it to `Request` because the
 *   auth helpers only read `headers`, `url`, and `json()`.
 * - Redis is mocked in-memory so we can exercise revoke behavior deterministically.
 */

type RedisLike = {
  get: (key: string) => Promise<unknown>;
  set: (key: string, value: unknown) => Promise<void>;
  del: (key: string) => Promise<void>;
  incr: (key: string) => Promise<number>;
  exists: (key: string) => Promise<number>;
  expire: (key: string, seconds: number) => Promise<void>;
  sadd: (key: string, value: string) => Promise<void>;
  srem: (key: string, value: string) => Promise<void>;
  smembers: (key: string) => Promise<string[]>;
  mget: (...keys: string[]) => Promise<unknown[]>;
  eval: (script: string, keys: string[], args: number[]) => Promise<number[]>;
  pipeline: () => {
    del: (key: string) => void;
    exists: (key: string) => void;
    srem: (key: string, value: string) => void;
    exec: () => Promise<number[]>;
  };
};

function createRedisMock(): RedisLike {
  const kv = new Map<string, unknown>();
  const sets = new Map<string, Set<string>>();

  const api: RedisLike = {
    async get(key) {
      return kv.get(key) ?? null;
    },
    async set(key, value) {
      kv.set(key, value);
    },
    async del(key) {
      kv.delete(key);
      sets.delete(key);
    },
    async incr(key) {
      const current = (kv.get(key) as number | undefined) ?? 0;
      const next = current + 1;
      kv.set(key, next);
      return next;
    },
    async exists(key) {
      return kv.has(key) || sets.has(key) ? 1 : 0;
    },
    async expire() {
      // TTL behavior isn't needed for these tests.
    },
    async sadd(key, value) {
      const s = sets.get(key) ?? new Set<string>();
      s.add(value);
      sets.set(key, s);
    },
    async srem(key, value) {
      const s = sets.get(key);
      if (!s) return;
      s.delete(value);
    },
    async smembers(key) {
      return [...(sets.get(key) ?? new Set<string>())];
    },
    async mget(...keys) {
      return keys.map((key) => kv.get(key) ?? null);
    },
    async eval(_script, keys, args) {
      const limit = Number(args[0]);
      const globalLimit = keys.length > 1 ? Number(args[1]) : limit;
      const identity = ((kv.get(keys[0]) as number | undefined) ?? 0) + 1;
      kv.set(keys[0], identity);
      if (keys.length > 1) {
        const global = ((kv.get(keys[1]) as number | undefined) ?? 0) + 1;
        kv.set(keys[1], global);
        return [
          identity <= limit && global <= globalLimit ? 1 : 0,
          Math.max(0, limit - identity),
          900,
        ];
      }
      return [identity <= limit ? 1 : 0, Math.max(0, limit - identity), 900];
    },
    pipeline() {
      const ops: Array<() => Promise<number>> = [];
      return {
        del(key: string) {
          ops.push(async () => {
            await api.del(key);
            return 1;
          });
        },
        exists(key: string) {
          ops.push(async () => api.exists(key));
        },
        srem(key: string, value: string) {
          ops.push(async () => {
            await api.srem(key, value);
            return 1;
          });
        },
        async exec() {
          const results: number[] = [];
          for (const op of ops) results.push(await op());
          return results;
        },
      };
    },
  };

  return api;
}

function mockRequest(opts: { headers?: Record<string, string>; jsonBody?: unknown }) {
  const headers = new Headers(opts.headers ?? {});
  return {
    headers,
    url: "http://localhost/api/test",
    async json() {
      return opts.jsonBody;
    },
  };
}

describe("auth security flows", () => {
  const ORIGINAL_ENV = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = {
      ...ORIGINAL_ENV,
      NODE_ENV: "test",
      AUTH_SECRET: "test-secret-key-for-jwt-signing-1234567890-EXTRA-LENGTH",
      ADMIN_PASSWORD: "a-very-strong-admin-password",
      UPLOAD_PIN: "secure-upload-passphrase",
    };
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
    vi.unstubAllGlobals();
  });

  it("safeCompare behaves correctly", async () => {
    vi.doMock("@/lib/platform/redis.server", () => ({ getRedis: () => null }));
    const { safeCompare } = await import("@/features/auth/auth.server");
    expect(safeCompare("secret", "secret")).toBe(true);
    expect(safeCompare("secret", "wrong")).toBe(false);
    expect(safeCompare("short", "much-longer-string")).toBe(false);
  });

  it("issues role-based TTL tokens (admin shorter than upload)", async () => {
    vi.doMock("@/lib/platform/redis.server", () => ({ getRedis: () => null }));
    const { handleVerifyRequest } = await import("@/features/auth/auth.server");

    const adminRes = await handleVerifyRequest(
      mockRequest({ jsonBody: { password: process.env.ADMIN_PASSWORD } }) as unknown as NextRequest,
      "admin",
    );
    const uploadRes = await handleVerifyRequest(
      mockRequest({ jsonBody: { pin: process.env.UPLOAD_PIN } }) as unknown as NextRequest,
      "upload",
    );

    const adminJson = (await adminRes.json()) as { token: string };
    const uploadJson = (await uploadRes.json()) as { token: string };

    const decodePayload = (token: string) => {
      const payloadB64 = token.split(".")[1];
      const padded =
        payloadB64.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((payloadB64.length + 3) % 4);
      return JSON.parse(Buffer.from(padded, "base64").toString("utf8")) as {
        role: string;
        iat: number;
        exp: number;
      };
    };

    const adminPayload = decodePayload(adminJson.token);
    const uploadPayload = decodePayload(uploadJson.token);

    expect(adminPayload.role).toBe("admin");
    expect(uploadPayload.role).toBe("upload");

    const adminTtl = adminPayload.exp - adminPayload.iat;
    const uploadTtl = uploadPayload.exp - uploadPayload.iat;
    expect(adminTtl).toBeLessThan(uploadTtl);
  });

  it("revoking a specific jti makes that token unauthorized", async () => {
    const redis = createRedisMock();
    const mget = vi.spyOn(redis, "mget");
    vi.doMock("@/lib/platform/redis.server", () => ({ getRedis: () => redis }));
    const { handleVerifyRequest, requireAuth } = await import("@/features/auth/auth.server");

    const verifyRes = await handleVerifyRequest(
      mockRequest({ jsonBody: { password: process.env.ADMIN_PASSWORD } }) as unknown as NextRequest,
      "admin",
    );
    const { token } = (await verifyRes.json()) as { token: string };
    expect(typeof token).toBe("string");

    const payloadB64 = token.split(".")[1];
    const padded =
      payloadB64.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((payloadB64.length + 3) % 4);
    const payload = JSON.parse(Buffer.from(padded, "base64").toString("utf8")) as {
      jti: string;
      exp: number;
    };

    // Revoke by jti (what the API route does)
    await redis.set(`auth:revoked-jti:${payload.jti}`, 1);

    const err = await requireAuth(
      mockRequest({ headers: { authorization: `Bearer ${token}` } }) as unknown as NextRequest,
      "admin",
    );
    expect(err).not.toBeNull();
    expect(err?.status).toBe(401);
    expect(mget).toHaveBeenCalledTimes(1);
    expect(mget).toHaveBeenCalledWith(
      `auth:revoked-jti:${payload.jti}`,
      "auth:token-version:admin",
    );
  });

  it("accepts upload auth via httpOnly cookie (no Authorization header)", async () => {
    const redis = createRedisMock();
    vi.doMock("@/lib/platform/redis.server", () => ({ getRedis: () => redis }));
    const { handleVerifyRequest, requireAuth } = await import("@/features/auth/auth.server");

    const uploadRes = await handleVerifyRequest(
      mockRequest({ jsonBody: { pin: process.env.UPLOAD_PIN } }) as unknown as NextRequest,
      "upload",
    );
    const { token } = (await uploadRes.json()) as { token: string };

    const req = new RealNextRequest(
      new Request("http://localhost/api/upload/transfer/presign", {
        headers: { cookie: `mah-auth-upload=${encodeURIComponent(token)}` },
      }),
    );

    const err = await requireAuth(req, "upload");
    expect(err).toBeNull();
  });

  it("prefers admin auth when both upload and admin cookies are present", async () => {
    const redis = createRedisMock();
    vi.doMock("@/lib/platform/redis.server", () => ({ getRedis: () => redis }));
    const { handleVerifyRequest, requireAuthWithPayload } =
      await import("@/features/auth/auth.server");

    const [uploadRes, adminRes] = await Promise.all([
      handleVerifyRequest(
        mockRequest({ jsonBody: { pin: process.env.UPLOAD_PIN } }) as unknown as NextRequest,
        "upload",
      ),
      handleVerifyRequest(
        mockRequest({
          jsonBody: { password: process.env.ADMIN_PASSWORD },
        }) as unknown as NextRequest,
        "admin",
      ),
    ]);

    const { token: uploadToken } = (await uploadRes.json()) as { token: string };
    const { token: adminToken } = (await adminRes.json()) as { token: string };

    const req = new RealNextRequest(
      new Request("http://localhost/api/upload/transfer/presign", {
        headers: {
          cookie: [
            `mah-auth-upload=${encodeURIComponent(uploadToken)}`,
            `mah-auth-admin=${encodeURIComponent(adminToken)}`,
          ].join("; "),
        },
      }),
    );

    const { error, payload } = await requireAuthWithPayload(req, "upload");
    expect(error).toBeNull();
    expect(payload?.role).toBe("admin");
  });

  it("step-up gate blocks destructive actions without x-admin-step-up", async () => {
    const redis = createRedisMock();
    vi.doMock("@/lib/platform/redis.server", () => ({ getRedis: () => redis }));
    const { handleVerifyRequest, requireAdminStepUp } = await import("@/features/auth/auth.server");

    const verifyRes = await handleVerifyRequest(
      mockRequest({ jsonBody: { password: process.env.ADMIN_PASSWORD } }) as unknown as NextRequest,
      "admin",
    );
    const { token } = (await verifyRes.json()) as { token: string };

    const missing = await requireAdminStepUp(
      mockRequest({ headers: { authorization: `Bearer ${token}` } }) as unknown as NextRequest,
    );
    expect(missing).not.toBeNull();
    expect(missing?.status).toBe(428);
  });

  it("maps named-admin mutations to explicit least-privilege permissions", async () => {
    vi.doMock("@/lib/platform/redis.server", () => ({ getRedis: () => null }));
    const { __authorizationTesting } =
      await import("@/features/auth/internal/authorization.server");
    const permissionFor = (path: string, method = "POST", body?: unknown) =>
      __authorizationTesting.requiredNamedAdminPermission(
        new Request(
          `http://localhost${path}`,
          body === undefined
            ? { method }
            : {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
              },
        ),
        "admin",
      );

    await expect(permissionFor("/api/admin/albums")).resolves.toBe("manageContent");
    await expect(permissionFor("/api/admin/game-pools")).resolves.toBe("manageScoring");
    await expect(permissionFor("/api/admin/surveys")).resolves.toBe("manageCommunications");
    await expect(permissionFor("/api/admin/pitches", "DELETE")).resolves.toBe("manageContent");
    await expect(permissionFor("/api/words")).resolves.toBe("manageContent");
    await expect(permissionFor("/api/best-dressed/voting/open")).resolves.toBe("manageScoring");
    await expect(permissionFor("/api/admin/operations/inbox", "PATCH")).resolves.toBe(
      "viewOperations",
    );
    await expect(
      permissionFor("/api/admin/events/summer/tickets", "POST", { action: "refund" }),
    ).resolves.toBe("executeRefunds");
    await expect(
      permissionFor("/api/admin/events/summer/tickets", "POST", {
        action: "retry-cancellation-refunds",
      }),
    ).resolves.toBe("executeRefunds");
    await expect(permissionFor("/api/admin/unmapped-mutation")).resolves.toBe(
      "manageGlobalSettings",
    );
    await expect(permissionFor("/api/admin/step-up")).resolves.toBeNull();
  });

  it("uses a fresh passkey session for named-admin step-up", async () => {
    const redis = createRedisMock();
    vi.doMock("@/lib/platform/redis.server", () => ({ getRedis: () => redis }));
    vi.doMock("@/lib/platform/postgres.server", () => ({
      query: async () => [
        {
          person_id: "person_named_admin",
          role_preset: "support",
          overrides: {},
        },
      ],
    }));
    vi.doMock("@/features/attendee-access/session.server", () => ({
      getAttendeeSessionForRequest: async () => ({
        personId: "person_named_admin",
        authenticatedAt: new Date().toISOString(),
        passkeyAuthenticatedAt: new Date().toISOString(),
        assurance: {
          primary: "passkey",
          factors: ["passkey"],
          phishingResistant: true,
          authenticatedAt: new Date().toISOString(),
        },
      }),
    }));
    const { createAdminStepUpToken, requireAuthWithPayload } =
      await import("@/features/auth/auth.server");

    const authority = await requireAuthWithPayload(
      new Request("http://localhost/api/admin/step-up", { method: "POST" }),
      "admin",
    );

    const response = await createAdminStepUpToken(
      new Request("http://localhost/api/admin/step-up", { method: "POST" }),
    );
    const body = (await response.json()) as { token?: unknown };

    expect(authority.actorType).toBe("admin");
    expect(authority.actorId).toBe("person_named_admin");
    expect(response.status).toBe(200);
    expect(typeof body.token).toBe("string");
  });

  it("step-up token is bound to the admin session (jti)", async () => {
    const redis = createRedisMock();
    vi.doMock("@/lib/platform/redis.server", () => ({ getRedis: () => redis }));
    const { handleVerifyRequest, createAdminStepUpToken, requireAdminStepUp } =
      await import("@/features/auth/auth.server");

    // Admin token A
    const verifyA = await handleVerifyRequest(
      mockRequest({
        headers: { "user-agent": "test-device-a" },
        jsonBody: { password: process.env.ADMIN_PASSWORD },
      }) as unknown as NextRequest,
      "admin",
    );
    const { token: tokenA } = (await verifyA.json()) as { token: string };

    // Admin token B
    const verifyB = await handleVerifyRequest(
      mockRequest({
        headers: { "user-agent": "test-device-b" },
        jsonBody: { password: process.env.ADMIN_PASSWORD },
      }) as unknown as NextRequest,
      "admin",
    );
    const { token: tokenB } = (await verifyB.json()) as { token: string };

    // Step-up token minted for session A
    const stepRes = await createAdminStepUpToken(
      mockRequest({
        headers: { authorization: `Bearer ${tokenA}` },
      }) as unknown as NextRequest,
      process.env.ADMIN_PASSWORD ?? "",
    );
    const stepJson = (await stepRes.json()) as { token?: string };
    expect(typeof stepJson.token).toBe("string");

    // Using tokenA's step-up while authed as tokenB must fail.
    const mismatch = await requireAdminStepUp(
      mockRequest({
        headers: {
          authorization: `Bearer ${tokenB}`,
          "x-admin-step-up": stepJson.token as string,
        },
      }) as unknown as NextRequest,
    );
    expect(mismatch).not.toBeNull();
    expect(mismatch?.status).toBe(401);
  });

  it("asks again after five minutes for serious changes and an hour for the guest list", async () => {
    const redis = createRedisMock();
    vi.doMock("@/lib/platform/redis.server", () => ({ getRedis: () => redis }));
    const {
      handleVerifyRequest,
      createAdminStepUpToken,
      issueAdminTokenForCli,
      requireAdminStepUp,
    } = await import("@/features/auth/auth.server");
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    const after = (minutes: number) => clock.mockReturnValue(start + minutes * 60_000);
    try {
      const verified = await handleVerifyRequest(
        mockRequest({
          jsonBody: { password: process.env.ADMIN_PASSWORD },
        }) as unknown as NextRequest,
        "admin",
      );
      const { token } = (await verified.json()) as { token: string };
      const browser = (more = {}) =>
        mockRequest({
          headers: { cookie: `mah-auth-admin=${token}`, ...more },
        }) as unknown as NextRequest;
      const ask = async (level: "strict" | "routine", request = browser(), password?: string) =>
        (await (await createAdminStepUpToken(request, password, level)).json()) as {
          token: string;
          code?: string;
        };

      // Signing in was the check, but a terminal's token has to show the password.
      const signedIn = await ask("strict");
      expect(typeof signedIn.token).toBe("string");
      const terminal = mockRequest({
        headers: { authorization: `Bearer ${token}` },
      }) as unknown as NextRequest;
      expect((await ask("routine", terminal)).code).toBe("PASSWORD_REQUIRED");
      const cli = await issueAdminTokenForCli({ ip: "127.0.0.1", ua: "cli" });
      const moved = mockRequest({
        headers: { cookie: `mah-auth-admin=${cli}` },
      }) as unknown as NextRequest;
      expect((await ask("routine", moved)).code).toBe("PASSWORD_REQUIRED");

      after(30);
      const held = browser({ "x-admin-step-up": signedIn.token });
      expect(await requireAdminStepUp(held, "routine")).toBeNull();
      expect((await requireAdminStepUp(held))?.status).toBe(401);
      expect((await ask("strict")).code).toBe("PASSWORD_REQUIRED");
      // A token handed out now is still only as fresh as the sign-in behind it.
      const routine = await ask("routine");
      const later = browser({ "x-admin-step-up": routine.token });
      expect(await requireAdminStepUp(later, "routine")).toBeNull();
      expect((await requireAdminStepUp(later))?.status).toBe(401);

      after(61);
      expect((await requireAdminStepUp(later, "routine"))?.status).toBe(401);
      expect((await ask("routine")).code).toBe("PASSWORD_REQUIRED");
      expect((await ask("routine", browser(), "wrong")).code).toBe("PASSWORD_INVALID");
      const again = await ask("strict", browser(), process.env.ADMIN_PASSWORD);
      expect(await requireAdminStepUp(browser({ "x-admin-step-up": again.token }))).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });

  it("token-version bump invalidates previously issued tokens", async () => {
    const redis = createRedisMock();
    vi.doMock("@/lib/platform/redis.server", () => ({ getRedis: () => redis }));
    const { handleVerifyRequest, requireAuth, revokeRoleTokens } =
      await import("@/features/auth/auth.server");

    const verify = await handleVerifyRequest(
      mockRequest({ jsonBody: { password: process.env.ADMIN_PASSWORD } }) as unknown as NextRequest,
      "admin",
    );
    const { token } = (await verify.json()) as { token: string };

    // Revoke admin role sessions by bumping token version.
    await revokeRoleTokens("admin");

    const err = await requireAuth(
      mockRequest({ headers: { authorization: `Bearer ${token}` } }) as unknown as NextRequest,
      "admin",
    );
    expect(err).not.toBeNull();
    expect(err?.status).toBe(401);
  });
});
