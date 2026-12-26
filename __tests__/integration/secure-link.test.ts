import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ revoke: vi.fn(), sendEmail: vi.fn() }));
vi.mock("@/features/attendee-access/session.server", () => ({
  revokeAttendeeSessionsForPerson: mocks.revoke,
}));
vi.mock("@/lib/platform/email.server", () => ({ sendEmail: mocks.sendEmail }));

import {
  createSecureToken,
  inspectSecureLink,
  undoAddedCredential,
} from "@/features/attendee-access/secure-link.server";
import { sendPersonSecurityNotice } from "@/features/attendee-access/security-notifications.server";
import { query } from "@/lib/platform/postgres.server";
import { applySchema, closeDatabase, describeWithDatabase, truncateAll } from "../helpers/postgres";

const MONTH = 30 * 24 * 60 * 60 * 1000;

async function person(emails: string[]) {
  const [{ id }] = await query<{ id: string }>(
    "insert into event_people default values returning id::text",
  );
  const identifiers = [];
  for (const email of emails) {
    const [row] = await query<{ id: string }>(
      `insert into event_person_identifiers(person_id,kind,value_hash,email_address,display_hint,verified_at)
       values ($1,'email',md5($2::text)||md5($2::text),$2::text,'a•••@example.com',now()) returning id::text`,
      [id, email],
    );
    identifiers.push(row!.id);
  }
  return { id, identifiers };
}

async function passkey(personId: string, label: string) {
  const [row] = await query<{ id: string }>(
    `insert into person_passkeys(person_id,credential_id,public_key,counter,transports,device_type,backed_up,label)
     values ($1,'credential-'||gen_random_uuid(),'\\x00',0,'{}','singleDevice',false,$2) returning id::text`,
    [personId, label],
  );
  return row!.id;
}

const working = async (table: string, where: string) =>
  (await query<{ id: string }>(`select id::text from ${table} where ${where} order by id`)).map(
    (row) => row.id,
  );

describeWithDatabase("“This wasn't me” (postgres)", () => {
  beforeAll(async () => {
    vi.stubEnv("AUTH_SECRET", "integration-test-secure-link-secret-32-characters");
    await applySchema();
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await closeDatabase();
  });
  beforeEach(async () => {
    await truncateAll();
    mocks.revoke.mockReset().mockResolvedValue(1);
    mocks.sendEmail.mockReset().mockResolvedValue({ ok: true });
  });

  it("takes away the passkey it names, once, and signs everybody out", async () => {
    const ada = await person(["ada@example.com"]);
    const mine = await passkey(ada.id, "mine");
    const theirs = await passkey(ada.id, "theirs");
    const token = createSecureToken({ kind: "passkey", id: theirs })!;
    expect(await inspectSecureLink(token)).toEqual({ kind: "passkey", name: "theirs" });
    expect(mocks.revoke).not.toHaveBeenCalled();
    expect(await undoAddedCredential(token)).toEqual({ ok: true });
    expect(await working("person_passkeys", "revoked_at is null")).toEqual([mine]);
    expect(mocks.revoke).toHaveBeenCalledExactlyOnceWith(ada.id);
    expect(await undoAddedCredential(token)).toMatchObject({ ok: false });
    expect(mocks.revoke).toHaveBeenCalledOnce();
  });

  it("does nothing for a changed or old link", async () => {
    const ada = await person(["ada@example.com"]);
    const [one, two] = [await passkey(ada.id, "one"), await passkey(ada.id, "two")];
    const token = createSecureToken({ kind: "passkey", id: one })!;
    const old = createSecureToken({ kind: "passkey", id: one }, Date.now() - MONTH - 1000)!;
    for (const bad of ["", "a.b.c", token.replace(one, two), `${token}x`, old])
      expect(await undoAddedCredential(bad)).toMatchObject({ ok: false });
    expect(await working("person_passkeys", "revoked_at is null")).toHaveLength(2);
  });

  it("takes away an added email", async () => {
    const ada = await person(["ada@example.com", "stranger@example.com"]);
    const token = createSecureToken({ kind: "email", id: ada.identifiers[1]! })!;
    expect(await undoAddedCredential(token)).toEqual({ ok: true });
    expect(await working("event_person_identifiers", "verified_at is not null")).toEqual([
      ada.identifiers[0],
    ]);
  });

  it("puts the button in the email only when there's something to take away", async () => {
    const ada = await person(["ada@example.com"]);
    const notice = { personId: ada.id, subject: "A passkey was added", message: "“iPhone”" };
    await sendPersonSecurityNotice({
      ...notice,
      added: { kind: "passkey", id: await passkey(ada.id, "iPhone") },
    });
    const { html, text } = mocks.sendEmail.mock.calls[0]![0];
    expect(html).toContain("This wasn&#39;t me");
    const token = /\/access\/secure#(\S+)/.exec(text)![1]!;
    expect(await inspectSecureLink(token)).toEqual({ kind: "passkey", name: "iPhone" });
    await sendPersonSecurityNotice({ ...notice, subject: "A passkey was removed" });
    expect(mocks.sendEmail.mock.calls[1]![0].text).toContain("Check my account");
    expect(mocks.sendEmail.mock.calls[1]![0].text).not.toContain("/access/secure");
  });
});
