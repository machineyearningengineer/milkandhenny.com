import { randomBytes, randomInt } from "node:crypto";

import { getCookie, setCookie } from "@tanstack/react-start/server";

import { getRedis } from "@/lib/platform/redis.server";
import { query } from "@/lib/platform/postgres.server";
import { log } from "@/lib/platform/logger.server";
import { getCookie as getRequestCookie } from "@/lib/http/cookies";
import { getEvent } from "@/features/events/store.server";
import { getTicketByCurrentReference, getTickets } from "@/features/tickets/store.server";
import { participantForTicket } from "@/features/event-scoring/store.server";
import { ATTENDEE_SESSION_COOKIE_NAME } from "./session-cookie";
import {
  deletePostgresAttendeeSession,
  listPostgresSessionsForPeople,
  mutatePostgresAttendeeSession,
  postgresAttendeeSessionsSelected,
  readPostgresAttendeeSession,
  readPostgresPersonSessionVersion,
  revokePostgresPersonSessions,
  writePostgresAttendeeSession,
} from "./session-postgres.server";

const SESSION_PREFIX = "event-scoring:attendee-session:";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 60;
const SESSION_ROTATION_MS = 1000 * 60 * 60 * 24 * 7;
const ATTENDEE_SESSION_SCHEMA_VERSION = 1;
const PENDING_MFA_LIFETIME_MS = 10 * 60 * 1_000;
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{32,64}$/;
const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SESSION_LOCK_PREFIX = "event-scoring:attendee-session-lock:";
const PERSON_SESSION_VERSION_PREFIX = "event-scoring:attendee-person-session-version:";
const SESSION_LOCK_TTL_MS = 5_000;
const SESSION_LOCK_ATTEMPTS = 12;
const RELEASE_LOCK_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
const WRITE_LOCKED_SESSION_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] and redis.call('exists', KEYS[2]) == 1 then redis.call('set', KEYS[2], ARGV[2], 'EX', ARGV[3]); return 1 else return 0 end";
const ROTATE_LOCKED_SESSION_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] and redis.call('exists', KEYS[2]) == 1 then redis.call('set', KEYS[3], ARGV[2], 'EX', ARGV[3]); redis.call('del', KEYS[2]); return 1 else return 0 end";

export type AttendeeTicketAccess = {
  ticketId: string;
  authorityVersion: number;
  eventSlug: string;
  eventId: string;
  participantId: string;
  mode: "scoring" | "view-only";
  addedAt: string;
};

export type AttendeeSession = {
  schemaVersion: typeof ATTENDEE_SESSION_SCHEMA_VERSION;
  id: string;
  tickets: AttendeeTicketAccess[];
  activeParticipantByEventId: Record<string, string>;
  personId?: string;
  personSessionVersion?: string;
  verifiedEmailHash?: string;
  authenticatedAt?: string;
  authenticationMethod?: "email" | "passkey";
  passkeyAuthenticatedAt?: string;
  passkeyId?: string;
  totpAuthenticatedAt?: string;
  totpId?: string;
  assurance?: {
    primary: "email" | "passkey";
    factors: Array<"email" | "passkey" | "totp" | "recovery-code">;
    phishingResistant: boolean;
    authenticatedAt: string;
    steppedUpAt?: string;
  };
  pendingMfa?: {
    personId: string;
    personSessionVersion?: string;
    verifiedEmailHash: string;
    returnTo: string;
    createdAt: string;
  };
  createdAt: string;
  lastSeenAt: string;
};

export type PersonAttendeeSessionSummary = {
  activeSessions: number;
  lastSeenAt?: string;
  authenticatedAt?: string;
};

export function pendingMfaIsFresh(
  pendingMfa: AttendeeSession["pendingMfa"],
  now = Date.now(),
): boolean {
  if (!pendingMfa) return false;
  const createdAt = Date.parse(pendingMfa.createdAt);
  return (
    Number.isFinite(createdAt) && createdAt <= now && now - createdAt <= PENDING_MFA_LIFETIME_MS
  );
}

const developmentSessions = new Map<string, AttendeeSession>();
const developmentSessionLocks = new Map<string, Promise<void>>();
const developmentPersonSessionVersions = new Map<string, string>();

function allowMemoryFallback(): boolean {
  return process.env.NODE_ENV !== "production";
}

function sessionId(): string {
  return randomBytes(24).toString("base64url");
}

function readSessionId(): string | null {
  const value = getCookie(ATTENDEE_SESSION_COOKIE_NAME);
  return typeof value === "string" && SESSION_ID_PATTERN.test(value) ? value : null;
}

function setSessionCookie(id: string): void {
  setCookie(ATTENDEE_SESSION_COOKIE_NAME, id, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

function isUuidV7(value: string): boolean {
  return UUID_V7_PATTERN.test(value);
}

function withoutIdentity(session: AttendeeSession): AttendeeSession {
  const {
    personId: _personId,
    personSessionVersion: _personSessionVersion,
    verifiedEmailHash: _email,
    authenticatedAt: _authenticatedAt,
    authenticationMethod: _authenticationMethod,
    passkeyAuthenticatedAt: _passkeyAuthenticatedAt,
    passkeyId: _passkeyId,
    totpAuthenticatedAt: _totpAuthenticatedAt,
    totpId: _totpId,
    assurance: _assurance,
    pendingMfa: _pendingMfa,
    ...anonymous
  } = session;
  return { ...anonymous, schemaVersion: ATTENDEE_SESSION_SCHEMA_VERSION };
}

function parseStored(value: unknown): AttendeeSession | null {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const candidate = parsed as Partial<AttendeeSession>;
  if (
    typeof candidate.id !== "string" ||
    !Array.isArray(candidate.tickets) ||
    !candidate.activeParticipantByEventId ||
    typeof candidate.activeParticipantByEventId !== "object"
  ) {
    return null;
  }
  return candidate as AttendeeSession;
}

type SessionRead = {
  session: AttendeeSession;
  schemaUpgradeNeeded: boolean;
};

async function legacyPersonExists(personId: string): Promise<boolean> {
  const rows = await query<{ exists: boolean }>(
    "select exists(select 1 from event_people where id = $1) as exists",
    [personId],
  );
  return rows[0]?.exists === true;
}

async function personSessionVersion(personId: string): Promise<string | undefined> {
  if (postgresAttendeeSessionsSelected()) return readPostgresPersonSessionVersion(personId);
  const redis = getRedis();
  if (redis) {
    const value = await redis.get<string>(`${PERSON_SESSION_VERSION_PREFIX}${personId}`);
    return typeof value === "string" ? value : undefined;
  }
  if (!allowMemoryFallback()) throw new Error("Attendee session persistence is unavailable");
  return developmentPersonSessionVersions.get(personId);
}

async function revokePersonSessionVersion(personId: string): Promise<void> {
  const version = sessionId();
  const redis = getRedis();
  if (redis) {
    await redis.set(`${PERSON_SESSION_VERSION_PREFIX}${personId}`, version);
    return;
  }
  if (!allowMemoryFallback()) throw new Error("Attendee session persistence is unavailable");
  developmentPersonSessionVersions.set(personId, version);
}

async function normalizeStoredSession(session: AttendeeSession): Promise<{
  session: AttendeeSession;
  changed: boolean;
}> {
  const legacySchema = session.schemaVersion !== ATTENDEE_SESSION_SCHEMA_VERSION;
  const existence = new Map<string, boolean>();
  const versions = new Map<string, string | undefined>();
  const validLegacyPerson = async (personId: string): Promise<boolean> => {
    if (!isUuidV7(personId)) return false;
    if (!legacySchema) return true;
    const cached = existence.get(personId);
    if (cached !== undefined) return cached;
    const exists = await legacyPersonExists(personId);
    existence.set(personId, exists);
    return exists;
  };

  const hasCurrentVersion = async (
    personId: string,
    sessionVersion: string | undefined,
  ): Promise<boolean> => {
    if (!versions.has(personId)) versions.set(personId, await personSessionVersion(personId));
    return versions.get(personId) === sessionVersion;
  };

  const invalidPersonId = Boolean(
    session.personId &&
    (!(await validLegacyPerson(session.personId)) ||
      !(await hasCurrentVersion(session.personId, session.personSessionVersion))),
  );
  const invalidPendingPersonId = Boolean(
    session.pendingMfa &&
    (!(await validLegacyPerson(session.pendingMfa.personId)) ||
      !(await hasCurrentVersion(
        session.pendingMfa.personId,
        session.pendingMfa.personSessionVersion,
      ))),
  );
  if (invalidPersonId) {
    log.warn(
      "attendee-access.session",
      "Invalidated an attendee identity during session validation",
    );
    return { session: withoutIdentity(session), changed: true };
  }
  if (invalidPendingPersonId) {
    const { pendingMfa: _pendingMfa, ...withoutPendingMfa } = session;
    log.warn("attendee-access.session", "Invalidated pending MFA during session validation");
    return {
      session: {
        ...withoutPendingMfa,
        schemaVersion: ATTENDEE_SESSION_SCHEMA_VERSION,
      },
      changed: true,
    };
  }
  if (legacySchema)
    return {
      session: { ...session, schemaVersion: ATTENDEE_SESSION_SCHEMA_VERSION },
      changed: true,
    };
  return { session, changed: false };
}

async function readById(id: string): Promise<SessionRead | null> {
  const redis = postgresAttendeeSessionsSelected() ? null : getRedis();
  const parsed = postgresAttendeeSessionsSelected()
    ? parseStored(await readPostgresAttendeeSession(id))
    : redis
      ? parseStored(await redis.get(`${SESSION_PREFIX}${id}`))
      : allowMemoryFallback()
        ? (developmentSessions.get(id) ?? null)
        : null;
  if (!parsed) return null;
  const normalized = await normalizeStoredSession(parsed);
  return {
    session: normalized.session,
    schemaUpgradeNeeded: normalized.changed,
  };
}

async function storedSessions(personIds: readonly string[] = []): Promise<AttendeeSession[]> {
  if (postgresAttendeeSessionsSelected()) return listPostgresSessionsForPeople(personIds);
  const redis = getRedis();
  if (redis) {
    const sessions: AttendeeSession[] = [];
    let cursor = "0";
    do {
      const [nextCursor, keys] = await redis.scan(cursor, {
        match: `${SESSION_PREFIX}*`,
        count: 100,
      });
      cursor = nextCursor;
      if (keys.length === 0) continue;
      const pipeline = redis.pipeline();
      for (const key of keys) pipeline.get(key);
      const values = await pipeline.exec();
      for (const value of values) {
        const session = parseStored(value);
        if (session) sessions.push(session);
      }
    } while (cursor !== "0");
    return sessions;
  }
  if (!allowMemoryFallback()) throw new Error("Attendee session persistence is unavailable");
  return [...developmentSessions.values()];
}

export async function attendeeSessionSummaries(
  personIds: readonly string[],
): Promise<Map<string, PersonAttendeeSessionSummary>> {
  const wanted = new Set(personIds);
  const summaries = new Map<string, PersonAttendeeSessionSummary>();
  const versions = new Map<string, Promise<string | undefined>>();
  if (wanted.size === 0) return summaries;
  for (const session of await storedSessions([...wanted])) {
    if (!session.personId || !wanted.has(session.personId)) continue;
    let expectedVersion = versions.get(session.personId);
    if (!expectedVersion) {
      expectedVersion = personSessionVersion(session.personId);
      versions.set(session.personId, expectedVersion);
    }
    if ((await expectedVersion) !== session.personSessionVersion) continue;
    const current = summaries.get(session.personId);
    const lastSeenAt =
      !current?.lastSeenAt || Date.parse(session.lastSeenAt) > Date.parse(current.lastSeenAt)
        ? session.lastSeenAt
        : current.lastSeenAt;
    const authenticatedAt =
      session.authenticatedAt &&
      (!current?.authenticatedAt ||
        Date.parse(session.authenticatedAt) > Date.parse(current.authenticatedAt))
        ? session.authenticatedAt
        : current?.authenticatedAt;
    summaries.set(session.personId, {
      activeSessions: (current?.activeSessions ?? 0) + 1,
      lastSeenAt,
      authenticatedAt,
    });
  }
  return summaries;
}

export async function revokeAttendeeSessionsForPerson(personId: string): Promise<number> {
  if (postgresAttendeeSessionsSelected()) return revokePostgresPersonSessions(personId);
  await revokePersonSessionVersion(personId);
  const sessions = (await storedSessions()).filter(
    (session) => session.personId === personId || session.pendingMfa?.personId === personId,
  );
  if (sessions.length === 0) return 0;
  const redis = getRedis();
  if (redis) {
    const pipeline = redis.pipeline();
    for (const session of sessions) pipeline.del(`${SESSION_PREFIX}${session.id}`);
    await pipeline.exec();
  } else if (allowMemoryFallback()) {
    for (const session of sessions) developmentSessions.delete(session.id);
  } else {
    throw new Error("Attendee session persistence is unavailable");
  }
  return sessions.length;
}

async function write(session: AttendeeSession): Promise<void> {
  if (postgresAttendeeSessionsSelected()) return writePostgresAttendeeSession(session);
  const redis = getRedis();
  if (redis) {
    await redis.set(`${SESSION_PREFIX}${session.id}`, session, { ex: SESSION_TTL_SECONDS });
    return;
  }
  if (!allowMemoryFallback()) throw new Error("Attendee session persistence is unavailable");
  developmentSessions.set(session.id, session);
}

type SessionMutation = {
  writeCurrent: (session: AttendeeSession) => Promise<void>;
  replaceCurrent: (session: AttendeeSession) => Promise<void>;
};

async function withSessionMutation<T>(
  id: string,
  use: (mutation: SessionMutation) => Promise<T>,
): Promise<T> {
  if (postgresAttendeeSessionsSelected()) return mutatePostgresAttendeeSession(id, use);
  const redis = getRedis();
  if (redis) {
    const owner = randomBytes(18).toString("base64url");
    const key = `${SESSION_LOCK_PREFIX}${id}`;
    let acquired = false;
    for (let attempt = 0; attempt < SESSION_LOCK_ATTEMPTS; attempt += 1) {
      acquired = Boolean(await redis.set(key, owner, { nx: true, px: SESSION_LOCK_TTL_MS }));
      if (acquired) break;
      await new Promise((resolve) => setTimeout(resolve, 20 + randomInt(20)));
    }
    if (!acquired) throw new Error("Attendee session is busy");
    try {
      const mutation: SessionMutation = {
        writeCurrent: async (session) => {
          if (session.id !== id) throw new Error("Cannot replace a session with a different ID");
          const committed = await redis.eval(
            WRITE_LOCKED_SESSION_SCRIPT,
            [key, `${SESSION_PREFIX}${id}`],
            [owner, JSON.stringify(session), String(SESSION_TTL_SECONDS)],
          );
          if (Number(committed) !== 1) throw new Error("Attendee session changed; try again");
        },
        replaceCurrent: async (session) => {
          if (session.id === id) throw new Error("Session rotation requires a new ID");
          const committed = await redis.eval(
            ROTATE_LOCKED_SESSION_SCRIPT,
            [key, `${SESSION_PREFIX}${id}`, `${SESSION_PREFIX}${session.id}`],
            [owner, JSON.stringify(session), String(SESSION_TTL_SECONDS)],
          );
          if (Number(committed) !== 1) throw new Error("Attendee session changed; try again");
        },
      };
      return await use(mutation);
    } finally {
      await redis.eval(RELEASE_LOCK_SCRIPT, [key], [owner]);
    }
  }

  if (!allowMemoryFallback()) throw new Error("Attendee session persistence is unavailable");
  const previous = developmentSessionLocks.get(id) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  developmentSessionLocks.set(id, tail);
  await previous;
  try {
    const assertCurrent = (): void => {
      if (!developmentSessions.has(id)) throw new Error("Attendee session changed; try again");
    };
    return await use({
      writeCurrent: async (session) => {
        if (session.id !== id) throw new Error("Cannot replace a session with a different ID");
        assertCurrent();
        developmentSessions.set(id, session);
      },
      replaceCurrent: async (session) => {
        if (session.id === id) throw new Error("Session rotation requires a new ID");
        assertCurrent();
        developmentSessions.set(session.id, session);
        developmentSessions.delete(id);
      },
    });
  } finally {
    release();
    if (developmentSessionLocks.get(id) === tail) developmentSessionLocks.delete(id);
  }
}

async function loadOrCreate(): Promise<AttendeeSession> {
  const existingId = readSessionId();
  const existing = existingId ? await readById(existingId) : null;
  if (existing?.schemaUpgradeNeeded)
    return rotateSession(existing.session, {
      personId: existing.session.personId,
      personSessionVersion: existing.session.personSessionVersion,
      verifiedEmailHash: existing.session.verifiedEmailHash,
      authenticatedAt: existing.session.authenticatedAt,
      authenticationMethod: existing.session.authenticationMethod,
      passkeyAuthenticatedAt: existing.session.passkeyAuthenticatedAt,
      passkeyId: existing.session.passkeyId,
      totpAuthenticatedAt: existing.session.totpAuthenticatedAt,
      totpId: existing.session.totpId,
      assurance: existing.session.assurance,
      pendingMfa: existing.session.pendingMfa,
    });
  if (existing) return existing.session;
  const now = new Date().toISOString();
  const created = {
    schemaVersion: ATTENDEE_SESSION_SCHEMA_VERSION,
    id: sessionId(),
    tickets: [],
    activeParticipantByEventId: {},
    createdAt: now,
    lastSeenAt: now,
  } satisfies AttendeeSession;
  await write(created);
  setSessionCookie(created.id);
  return created;
}

export async function ensureAttendeeSession(): Promise<AttendeeSession> {
  return loadOrCreate();
}

async function rotateSession(
  session: AttendeeSession,
  changes: Pick<
    AttendeeSession,
    | "personId"
    | "personSessionVersion"
    | "verifiedEmailHash"
    | "authenticatedAt"
    | "authenticationMethod"
    | "passkeyAuthenticatedAt"
    | "passkeyId"
    | "totpAuthenticatedAt"
    | "totpId"
    | "assurance"
    | "pendingMfa"
  >,
): Promise<AttendeeSession> {
  const rotated = await withSessionMutation(session.id, async (mutation) => {
    const current = await readById(session.id);
    if (!current) throw new Error("Attendee session changed; try again");
    const now = new Date().toISOString();
    const rotated = {
      ...current.session,
      ...changes,
      id: sessionId(),
      createdAt: now,
      lastSeenAt: now,
    } satisfies AttendeeSession;
    await mutation.replaceCurrent(rotated);
    return rotated;
  });
  setSessionCookie(rotated.id);
  return rotated;
}

export async function authenticateAttendeeSession(input: {
  personId: string;
  verifiedEmailHash?: string;
  method?: "email" | "passkey";
  passkeyId?: string;
}): Promise<AttendeeSession> {
  if (!isUuidV7(input.personId)) throw new Error("Attendee person ID must be UUIDv7");
  const session = await loadOrCreate();
  const now = new Date().toISOString();
  const method = input.method ?? "email";
  const version = await personSessionVersion(input.personId);
  return rotateSession(session, {
    personId: input.personId,
    personSessionVersion: version,
    verifiedEmailHash: input.verifiedEmailHash,
    authenticatedAt: now,
    authenticationMethod: method,
    passkeyAuthenticatedAt: method === "passkey" ? now : undefined,
    passkeyId: method === "passkey" ? input.passkeyId : undefined,
    totpAuthenticatedAt: undefined,
    totpId: undefined,
    assurance: {
      primary: method,
      factors: [method],
      phishingResistant: method === "passkey",
      authenticatedAt: now,
      steppedUpAt: method === "passkey" ? now : undefined,
    },
    pendingMfa: undefined,
  });
}

export async function beginAttendeeMfaSession(input: {
  personId: string;
  verifiedEmailHash: string;
  returnTo: string;
}): Promise<AttendeeSession> {
  if (!isUuidV7(input.personId)) throw new Error("Attendee person ID must be UUIDv7");
  const session = await loadOrCreate();
  const version = await personSessionVersion(input.personId);
  return rotateSession(session, {
    personId: undefined,
    personSessionVersion: undefined,
    verifiedEmailHash: undefined,
    authenticatedAt: undefined,
    authenticationMethod: undefined,
    passkeyAuthenticatedAt: undefined,
    passkeyId: undefined,
    totpAuthenticatedAt: undefined,
    totpId: undefined,
    assurance: undefined,
    pendingMfa: {
      personId: input.personId,
      personSessionVersion: version,
      verifiedEmailHash: input.verifiedEmailHash,
      returnTo: input.returnTo,
      createdAt: new Date().toISOString(),
    },
  });
}

export async function completeAttendeeMfaSession(input: {
  factor: "totp" | "recovery-code";
  totpId?: string;
}): Promise<AttendeeSession | null> {
  const session = await getAttendeeSession();
  if (!session?.pendingMfa || !pendingMfaIsFresh(session.pendingMfa)) return null;
  const now = new Date().toISOString();
  return rotateSession(session, {
    personId: session.pendingMfa.personId,
    personSessionVersion: session.pendingMfa.personSessionVersion,
    verifiedEmailHash: session.pendingMfa.verifiedEmailHash,
    authenticatedAt: now,
    authenticationMethod: "email",
    passkeyAuthenticatedAt: undefined,
    passkeyId: undefined,
    totpAuthenticatedAt: now,
    totpId: input.totpId,
    assurance: {
      primary: "email",
      factors: ["email", input.factor],
      phishingResistant: false,
      authenticatedAt: now,
      steppedUpAt: now,
    },
    pendingMfa: undefined,
  });
}

export async function stepUpAttendeeSession(input: {
  factor: "totp";
  totpId: string;
}): Promise<AttendeeSession | null> {
  const session = await getAttendeeSession();
  if (!session?.personId || !session.authenticatedAt) return null;
  const now = new Date().toISOString();
  const primary = session.authenticationMethod ?? "email";
  return rotateSession(session, {
    personId: session.personId,
    personSessionVersion: session.personSessionVersion,
    verifiedEmailHash: session.verifiedEmailHash,
    authenticatedAt: session.authenticatedAt,
    authenticationMethod: primary,
    passkeyAuthenticatedAt: session.passkeyAuthenticatedAt,
    passkeyId: session.passkeyId,
    totpAuthenticatedAt: now,
    totpId: input.totpId,
    assurance: {
      primary,
      factors: Array.from(new Set([...(session.assurance?.factors ?? [primary]), input.factor])),
      phishingResistant: session.assurance?.phishingResistant ?? primary === "passkey",
      authenticatedAt: session.assurance?.authenticatedAt ?? session.authenticatedAt,
      steppedUpAt: now,
    },
    pendingMfa: undefined,
  });
}

export async function signOutAttendeeSession(): Promise<AttendeeSession | null> {
  const session = await getAttendeeSession();
  if (!session) return null;
  const anonymous = withoutIdentity(session);
  return rotateSession(anonymous, {
    personId: undefined,
    personSessionVersion: undefined,
    verifiedEmailHash: undefined,
    authenticatedAt: undefined,
    authenticationMethod: undefined,
    passkeyAuthenticatedAt: undefined,
    passkeyId: undefined,
    totpAuthenticatedAt: undefined,
    totpId: undefined,
    assurance: undefined,
    pendingMfa: undefined,
  });
}

export async function getAttendeeSession(): Promise<AttendeeSession | null> {
  const id = readSessionId();
  if (!id) return null;
  const read = await readById(id);
  if (!read) return null;
  const { session } = read;
  if (read.schemaUpgradeNeeded)
    return rotateSession(session, {
      personId: session.personId,
      personSessionVersion: session.personSessionVersion,
      verifiedEmailHash: session.verifiedEmailHash,
      authenticatedAt: session.authenticatedAt,
      authenticationMethod: session.authenticationMethod,
      passkeyAuthenticatedAt: session.passkeyAuthenticatedAt,
      passkeyId: session.passkeyId,
      totpAuthenticatedAt: session.totpAuthenticatedAt,
      totpId: session.totpId,
      assurance: session.assurance,
      pendingMfa: session.pendingMfa,
    });
  if (Date.now() - Date.parse(session.createdAt) >= SESSION_ROTATION_MS) {
    return rotateSession(session, {
      personId: session.personId,
      personSessionVersion: session.personSessionVersion,
      verifiedEmailHash: session.verifiedEmailHash,
      authenticatedAt: session.authenticatedAt,
      authenticationMethod: session.authenticationMethod,
      passkeyAuthenticatedAt: session.passkeyAuthenticatedAt,
      passkeyId: session.passkeyId,
      totpAuthenticatedAt: session.totpAuthenticatedAt,
      totpId: session.totpId,
      assurance: session.assurance,
      pendingMfa: session.pendingMfa,
    });
  }
  return session;
}

/** Read identity for an explicit HTTP request without relying on Start context. */
export async function getAttendeeSessionForRequest(
  request: Request,
): Promise<AttendeeSession | null> {
  const id = getRequestCookie(request, ATTENDEE_SESSION_COOKIE_NAME);
  if (!id || !SESSION_ID_PATTERN.test(id)) return null;
  return (await readById(id))?.session ?? null;
}

export async function openAttendeeTicket(input: {
  ticketId: string;
  eventSlug: string;
  mode: AttendeeTicketAccess["mode"];
}): Promise<{ session: AttendeeSession; ticket: AttendeeTicketAccess } | null> {
  const ticket = await getTicketByCurrentReference(input.ticketId);
  if (!ticket || ticket.eventSlug !== input.eventSlug || ticket.status !== "valid") return null;
  const event = await getEvent(input.eventSlug);
  if (!event?.eventId || event.status === "cancelled") return null;
  const eventId = event.eventId;
  const participant = await participantForTicket(ticket.id);
  if (!participant || participant.eventSlug !== input.eventSlug) return null;
  const initial = await loadOrCreate();
  return withSessionMutation(initial.id, async (mutation) => {
    const current = await readById(initial.id);
    if (!current) throw new Error("Attendee session changed; try again");
    const session = current.session;
    const existing = session.tickets.find((entry) => entry.ticketId === ticket.id);
    const access: AttendeeTicketAccess = {
      ticketId: ticket.id,
      authorityVersion: ticket.authorityVersion ?? 0,
      eventSlug: input.eventSlug,
      eventId,
      participantId: participant.id,
      mode: existing && input.mode === "view-only" ? existing.mode : input.mode,
      addedAt: existing?.addedAt ?? new Date().toISOString(),
    };
    let tickets = session.tickets.some((entry) => entry.ticketId === access.ticketId)
      ? session.tickets.map((entry) =>
          entry.ticketId === access.ticketId ? { ...entry, mode: access.mode } : entry,
        )
      : [...session.tickets, access];
    const activeParticipantByEventId = { ...session.activeParticipantByEventId };
    if (access.mode === "scoring") {
      tickets = tickets.map((entry) =>
        entry.eventId === eventId && entry.ticketId !== access.ticketId
          ? { ...entry, mode: "view-only" as const }
          : entry,
      );
      activeParticipantByEventId[eventId] = participant.id;
    } else if (activeParticipantByEventId[eventId] === participant.id) {
      delete activeParticipantByEventId[eventId];
    }
    const updated = {
      ...session,
      tickets,
      activeParticipantByEventId,
      lastSeenAt: new Date().toISOString(),
    } satisfies AttendeeSession;
    await mutation.writeCurrent(updated);
    setSessionCookie(updated.id);
    return { session: updated, ticket: access };
  });
}

export async function activeParticipantForEvent(eventSlug: string): Promise<string | undefined> {
  const [session, event] = await Promise.all([getAttendeeSession(), getEvent(eventSlug)]);
  if (!session || !event?.eventId) return undefined;
  const explicitlyActive = session.activeParticipantByEventId[event.eventId];
  if (explicitlyActive) {
    const opened = await validOpenedTickets(session, eventSlug);
    if (opened.some((entry) => entry.participantId === explicitlyActive)) return explicitlyActive;
  }
  if (!session.personId) return undefined;
  const linked = await query<{ id: string }>(
    `select id from event_participants
      where event_slug = $1 and person_id = $2 and status = 'active'
      order by created_at asc,id asc limit 1`,
    [eventSlug, session.personId],
  );
  return linked[0]?.id;
}

export async function ticketPointSelection(ticketId: string): Promise<{
  mode: AttendeeTicketAccess["mode"];
  active: boolean;
  eventHasActive: boolean;
}> {
  const ticket = await getTicketByCurrentReference(ticketId);
  if (!ticket) return { mode: "view-only", active: false, eventHasActive: false };
  const participant = await participantForTicket(ticket.id);
  if (!participant) return { mode: "view-only", active: false, eventHasActive: false };
  const activeParticipantId = await activeParticipantForEvent(ticket.eventSlug);
  const active = activeParticipantId === participant.id;
  return {
    mode: active ? "scoring" : "view-only",
    active,
    eventHasActive: Boolean(activeParticipantId),
  };
}

export async function openedTicketsForEvent(eventSlug: string): Promise<AttendeeTicketAccess[]> {
  const session = await getAttendeeSession();
  return session ? validOpenedTickets(session, eventSlug) : [];
}

/**
 * The ticket a current link opens. The link is the credential, the same as the QR it shows, so holding it is
 * enough. A link replaced by a transfer finds nothing.
 */
export async function ticketAccessForReference(
  ticketReference: string,
): Promise<{ ticketId: string; eventSlug: string; participantId: string } | null> {
  const ticket = await getTicketByCurrentReference(ticketReference);
  if (!ticket || ticket.status !== "valid") return null;
  const [event, participant] = await Promise.all([
    getEvent(ticket.eventSlug),
    participantForTicket(ticket.id),
  ]);
  if (!event || event.status === "cancelled" || !participant) return null;
  return { ticketId: ticket.id, eventSlug: ticket.eventSlug, participantId: participant.id };
}

async function validOpenedTickets(
  session: AttendeeSession,
  eventSlug: string,
): Promise<AttendeeTicketAccess[]> {
  const event = await getEvent(eventSlug);
  if (!event || event.status === "cancelled") return [];
  const opened = session.tickets.filter((ticket) => ticket.eventSlug === eventSlug);
  if (opened.length === 0) return [];
  const current = new Map(
    (await getTickets(opened.map(({ ticketId }) => ticketId))).map((ticket) => [ticket.id, ticket]),
  );
  return opened.filter((access) => {
    const ticket = current.get(access.ticketId);
    return (
      ticket?.status === "valid" &&
      typeof access.authorityVersion === "number" &&
      access.authorityVersion === (ticket.authorityVersion ?? 0)
    );
  });
}

export async function openedParticipantForEvent(
  eventSlug: string,
  ticketId?: string,
): Promise<string | undefined> {
  const tickets = await openedTicketsForEvent(eventSlug);
  if (ticketId) {
    const ticket = await getTicketByCurrentReference(ticketId);
    return ticket
      ? tickets.find((entry) => entry.ticketId === ticket.id)?.participantId
      : undefined;
  }
  return tickets.length === 1 ? tickets[0]?.participantId : undefined;
}

export async function clearAttendeeSession(): Promise<void> {
  const id = readSessionId();
  if (!id) return;
  if (postgresAttendeeSessionsSelected()) await deletePostgresAttendeeSession(id);
  else {
    const redis = getRedis();
    if (redis) await redis.del(`${SESSION_PREFIX}${id}`);
    else if (allowMemoryFallback()) developmentSessions.delete(id);
  }
  setCookie(ATTENDEE_SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}
