import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";

/**
 * Integration tests for checkpoint consumption and scanner links, against
 * real Postgres.
 *
 * The property that matters at a catering hatch is the same shape as the
 * door's: a bundle of N units hands out exactly N under simultaneous scans.
 * That guarantee is a guarded upsert, so it is tested against a real
 * database.
 */

process.env.AUTH_SECRET = "test-secret-value-long-enough-to-pass";

vi.mock("@/lib/platform/redis.server", () => ({
  getRedis: () => null,
  getRedisRestConfig: () => null,
}));

import { applySchema, closeDatabase, describeWithDatabase, truncateAll } from "../helpers/postgres";
import { putEvent } from "@/features/events/store.server";
import { normaliseEventInput } from "@/features/events/events.server";
import { issueTickets, voidTicket } from "@/features/tickets/tickets.server";
import {
  checkpointScan,
  deleteCheckpoint,
  getCheckpointSummaries,
  listCheckpoints,
  undoCheckpointUse,
  upsertCheckpoint,
} from "@/features/tickets/checkpoints.server";
import {
  createScannerLink,
  listScannerLinks,
  resolveScannerLink,
  revokeScannerLink,
} from "@/features/tickets/scanner-links.server";
import {
  cancelGuestRequest,
  createGuestRequest,
  decideGuestRequest,
  listGuestRequests,
  listGuestRequestsForToken,
} from "@/features/tickets/guest-requests.server";
import { getTicket, lookupTicketsByEmail } from "@/features/tickets/tickets.server";
import { updateTicketHolder } from "@/features/tickets/store.server";
import { renderEventMessage } from "@/features/tickets/email.server";
import { buildTicketQrPayload, generateTicketId } from "@/features/tickets/qr.server";
import { query } from "@/lib/platform/postgres.server";
import { checkpointAllowanceFor } from "@/features/tickets/checkpoint-types";

const SLUG = "supper-club";

async function seedEvent(): Promise<void> {
  const result = normaliseEventInput({
    slug: SLUG,
    title: "Supper Club",
    status: "published",
    area: "East London",
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    ticketTypes: [
      {
        id: "entry",
        name: "Entry",
        priceMinor: 0,
        currency: "GBP",
        quantity: 50,
        perPersonLimit: 4,
      },
      {
        id: "vip",
        name: "VIP Bundle",
        priceMinor: 0,
        currency: "GBP",
        quantity: 50,
        perPersonLimit: 4,
      },
    ],
  });
  if (!result.ok) throw new Error(result.error);
  await putEvent(result.value);
}

async function seedDinnerCheckpoint(): Promise<void> {
  const result = await upsertCheckpoint({
    eventSlug: SLUG,
    id: "dinner",
    name: "Dinner",
    defaultAllowance: 1,
    allowances: { vip: 3 },
  });
  if (!result.ok) throw new Error(result.error);
}

async function issueOne(ticketTypeId: string, name = "Alice") {
  const result = await issueTickets({
    eventSlug: SLUG,
    ticketTypeId,
    holderName: name,
    quantity: 1,
    kind: "free",
  });
  if (!result.ok) throw new Error(result.error);
  return result.value.tickets[0];
}

describeWithDatabase("ticket admission operations (postgres)", () => {
  beforeAll(async () => {
    await applySchema();
  });

  afterAll(async () => {
    await closeDatabase();
  });

  beforeEach(async () => {
    await truncateAll();
  });

  describe("checkpoints", () => {
    beforeEach(async () => {
      await seedEvent();
      await seedDinnerCheckpoint();
    });

    it("consumes one unit per scan and reports the remainder", async () => {
      const ticket = await issueOne("entry");

      const first = await checkpointScan({
        scanned: buildTicketQrPayload(ticket.id),
        eventSlug: SLUG,
        checkpointId: "dinner",
      });
      expect(first.result).toBe("consumed");
      if (first.result !== "consumed") return;
      expect(first.ticket.used).toBe(1);
      expect(first.ticket.allowance).toBe(1);

      const second = await checkpointScan({
        scanned: ticket.id,
        eventSlug: SLUG,
        checkpointId: "dinner",
      });
      expect(second.result).toBe("exhausted");
    });

    it("accepts only the rotated public credential after a transfer", async () => {
      const ticket = await issueOne("entry", "Transferred holder");
      const publicId = generateTicketId();
      await query(`update tickets set access_reference = $2 where id = $1`, [ticket.id, publicId]);

      const oldCredential = await checkpointScan({
        scanned: buildTicketQrPayload(ticket.id),
        eventSlug: SLUG,
        checkpointId: "dinner",
      });
      expect(oldCredential.result).toBe("not-found");

      const currentCredential = await checkpointScan({
        scanned: buildTicketQrPayload(publicId),
        eventSlug: SLUG,
        checkpointId: "dinner",
      });
      expect(currentCredential.result).toBe("consumed");
      if (currentCredential.result === "consumed") {
        expect(currentCredential.ticket.ticketId).toBe(publicId);
      }
    });

    it("honours per-type allowance overrides", async () => {
      const vip = await issueOne("vip", "Bea");

      for (let i = 1; i <= 3; i += 1) {
        const scan = await checkpointScan({
          scanned: vip.id,
          eventSlug: SLUG,
          checkpointId: "dinner",
        });
        expect(scan.result).toBe("consumed");
        if (scan.result === "consumed") expect(scan.ticket.used).toBe(i);
      }

      const fourth = await checkpointScan({
        scanned: vip.id,
        eventSlug: SLUG,
        checkpointId: "dinner",
      });
      expect(fourth.result).toBe("exhausted");
    });

    it("never over-hands-out under simultaneous scans", async () => {
      const vip = await issueOne("vip", "Cara");

      const scans = await Promise.all(
        Array.from({ length: 8 }, () =>
          checkpointScan({ scanned: vip.id, eventSlug: SLUG, checkpointId: "dinner" }),
        ),
      );
      const consumed = scans.filter((scan) => scan.result === "consumed");
      expect(consumed.length).toBe(3);
      const summaries = await getCheckpointSummaries(SLUG);
      expect(summaries.find((entry) => entry.checkpointId === "dinner")?.unitsUsed).toBe(3);
    });

    it("refuses more than remains in one ask", async () => {
      const vip = await issueOne("vip", "Dan");
      const first = await checkpointScan({
        scanned: vip.id,
        eventSlug: SLUG,
        checkpointId: "dinner",
        consume: 2,
      });
      expect(first.result).toBe("consumed");

      const over = await checkpointScan({
        scanned: vip.id,
        eventSlug: SLUG,
        checkpointId: "dinner",
        consume: 2,
      });
      expect(over.result).toBe("over-remaining");
    });

    it("treats a zero allowance as not included", async () => {
      await upsertCheckpoint({
        eventSlug: SLUG,
        id: "cloakroom",
        name: "Cloakroom",
        defaultAllowance: 0,
        allowances: { vip: 1 },
      });
      const entry = await issueOne("entry", "Eve");
      const scan = await checkpointScan({
        scanned: entry.id,
        eventSlug: SLUG,
        checkpointId: "cloakroom",
      });
      expect(scan.result).toBe("not-included");
    });

    it("peeks without consuming when consume is 0", async () => {
      const ticket = await issueOne("entry", "Fay");
      const peek = await checkpointScan({
        scanned: ticket.id,
        eventSlug: SLUG,
        checkpointId: "dinner",
        consume: 0,
      });
      expect(peek.result).toBe("consumed");
      if (peek.result === "consumed") expect(peek.ticket.used).toBe(0);

      const real = await checkpointScan({
        scanned: ticket.id,
        eventSlug: SLUG,
        checkpointId: "dinner",
      });
      expect(real.result).toBe("consumed");
    });

    it("undo puts a unit back", async () => {
      const ticket = await issueOne("entry", "Gus");
      await checkpointScan({ scanned: ticket.id, eventSlug: SLUG, checkpointId: "dinner" });

      const undo = await undoCheckpointUse({
        eventSlug: SLUG,
        checkpointId: "dinner",
        ticketId: ticket.id,
      });
      expect(undo.ok).toBe(true);
      if (undo.ok) expect(undo.value.used).toBe(0);

      const again = await checkpointScan({
        scanned: ticket.id,
        eventSlug: SLUG,
        checkpointId: "dinner",
      });
      expect(again.result).toBe("consumed");
    });

    it("rejects void tickets and wrong events", async () => {
      const ticket = await issueOne("entry", "Hal");
      await voidTicket(ticket.id);
      const scan = await checkpointScan({
        scanned: ticket.id,
        eventSlug: SLUG,
        checkpointId: "dinner",
      });
      expect(scan.result).toBe("void");

      // A ticket from another night, scanned at this event's checkpoint.
      const otherEvent = normaliseEventInput({
        slug: "other-night",
        title: "Other Night",
        status: "published",
        area: "East London",
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        ticketTypes: [
          {
            id: "entry",
            name: "Entry",
            priceMinor: 0,
            currency: "GBP",
            quantity: 5,
            perPersonLimit: 2,
          },
        ],
      });
      if (!otherEvent.ok) throw new Error(otherEvent.error);
      await putEvent(otherEvent.value);
      const foreign = await issueTickets({
        eventSlug: "other-night",
        ticketTypeId: "entry",
        holderName: "Ida",
        quantity: 1,
        kind: "free",
      });
      if (!foreign.ok) throw new Error(foreign.error);

      const wrong = await checkpointScan({
        scanned: foreign.value.tickets[0].id,
        eventSlug: SLUG,
        checkpointId: "dinner",
      });
      expect(wrong.result).toBe("wrong-event");

      // And a station that simply does not exist.
      const fresh = await issueOne("entry", "Kim");
      const unknown = await checkpointScan({
        scanned: fresh.id,
        eventSlug: SLUG,
        checkpointId: "no-such-station",
      });
      expect(unknown.result).toBe("unknown-checkpoint");
    });

    it("tells the scanner what the rest of the order still has", async () => {
      // One buyer, two VIP tickets — the plus-one's QR lives on the same phone.
      const issued = await issueTickets({
        eventSlug: SLUG,
        ticketTypeId: "vip",
        holderName: "Pair Buyer",
        quantity: 2,
        kind: "free",
      });
      if (!issued.ok) throw new Error(issued.error);
      const [first, second] = issued.value.tickets;

      // Drain the first ticket's 3 dinners.
      const drained = await checkpointScan({
        scanned: first.id,
        eventSlug: SLUG,
        checkpointId: "dinner",
        consume: 3,
      });
      expect(drained.result).toBe("consumed");
      if (drained.result === "consumed") {
        expect(drained.group).toEqual({ otherTickets: 1, othersLeft: 3 });
      }

      // Re-scanning the drained QR must point at the sibling, not say "done".
      const rescanned = await checkpointScan({
        scanned: first.id,
        eventSlug: SLUG,
        checkpointId: "dinner",
      });
      expect(rescanned.result).toBe("exhausted");
      if (rescanned.result === "exhausted") {
        expect(rescanned.group).toEqual({ otherTickets: 1, othersLeft: 3 });
      }

      // Serving off the sibling shrinks what's left for the group.
      await checkpointScan({ scanned: second.id, eventSlug: SLUG, checkpointId: "dinner" });
      const after = await checkpointScan({
        scanned: first.id,
        eventSlug: SLUG,
        checkpointId: "dinner",
      });
      expect(after.result === "exhausted" && after.group?.othersLeft).toBe(2);

      // A single-ticket order carries no group at all.
      const solo = await issueOne("entry", "Solo");
      const soloScan = await checkpointScan({
        scanned: solo.id,
        eventSlug: SLUG,
        checkpointId: "dinner",
      });
      expect(soloScan.result === "consumed" && soloScan.group).toBeUndefined();
    });

    it("a single-scan station clamps every scan to one unit", async () => {
      await upsertCheckpoint({
        eventSlug: SLUG,
        id: "strict-bar",
        name: "Strict Bar",
        defaultAllowance: 3,
        allowances: {},
        multiScan: false,
      });
      const ticket = await issueOne("entry", "Sip");
      const scan = await checkpointScan({
        scanned: ticket.id,
        eventSlug: SLUG,
        checkpointId: "strict-bar",
        consume: 3,
      });
      expect(scan.result).toBe("consumed");
      if (scan.result === "consumed") {
        expect(scan.consumed).toBe(1);
        expect(scan.ticket.used).toBe(1);
      }
    });

    it("deleting a checkpoint removes it and its usage", async () => {
      const ticket = await issueOne("entry", "Jo");
      await checkpointScan({ scanned: ticket.id, eventSlug: SLUG, checkpointId: "dinner" });

      const removed = await deleteCheckpoint(SLUG, "dinner");
      expect(removed.ok).toBe(true);
      expect(await listCheckpoints(SLUG)).toHaveLength(0);

      const scan = await checkpointScan({
        scanned: ticket.id,
        eventSlug: SLUG,
        checkpointId: "dinner",
      });
      expect(scan.result).toBe("unknown-checkpoint");
    });

    it("allowance helper prefers the override and falls back to the default", () => {
      const checkpoint = { defaultAllowance: 1, allowances: { vip: 3, none: 0 } };
      expect(checkpointAllowanceFor(checkpoint, "vip")).toBe(3);
      expect(checkpointAllowanceFor(checkpoint, "none")).toBe(0);
      expect(checkpointAllowanceFor(checkpoint, "entry")).toBe(1);
    });
  });

  describe("scanner links", () => {
    beforeEach(async () => {
      await seedEvent();
      await seedDinnerCheckpoint();
    });

    it("pairs once per browser with separate revocation, counts and undo", async () => {
      const { startPairing, pairSecurity, renamePaired, stopPairing } =
        await import("@/features/tickets/scanner-links.server");
      const { redeemTicket, undoDoorCheckIn } = await import("@/features/tickets/tickets.server");
      const window = await startPairing(SLUG);
      if (!window) throw Error("missing window");
      const a = "browser-one",
        b = "browser-two";
      const [one, again, two] = await Promise.all(
        [a, a, b].map((id) => pairSecurity(window.code, id)),
      );
      if (!one || !two) throw Error("missing phone");
      expect(one).toEqual(again);
      expect(one).not.toEqual(two);
      expect(await resolveScannerLink(one, b)).toBeNull();
      expect(await resolveScannerLink(one)).toBeNull();
      const link = await resolveScannerLink(one, a);
      expect(link?.permissions).toEqual({
        checkIn: true,
        addGuests: false,
        requestGuests: false,
        approveRequests: false,
      });
      const ticket = await issueOne("entry", "Guest");
      const scan = {
        eventSlug: SLUG,
        scanned: ticket.id,
        pairedId: link!.pairedId,
        redeemedBy: link!.label,
      };
      await redeemTicket(scan);
      await redeemTicket(scan);
      expect(await renamePaired(SLUG, one, "Sam")).toBe(true);
      expect((await listScannerLinks(SLUG)).find((l) => l.token === one)).toMatchObject({
        label: "Sam",
        checkIns: 1,
      });
      expect(
        await undoDoorCheckIn(ticket.id, SLUG, (await resolveScannerLink(two, b))!.pairedId),
      ).toBe(false);
      expect(await undoDoorCheckIn(ticket.id, SLUG, link!.pairedId)).toBe(true);
      expect((await listScannerLinks(SLUG)).find((l) => l.token === one)?.checkIns).toBe(0);
      await revokeScannerLink(one);
      expect(await pairSecurity(window.code, a)).toBeNull();
      expect(await resolveScannerLink(one, a)).toBeNull();
      const replacement = await startPairing(SLUG);
      const fresh = await pairSecurity(replacement!.code, a);
      expect(fresh).toBeTruthy();
      expect(fresh).not.toEqual(one);
      expect(await resolveScannerLink(one, a)).toBeNull();
      expect(await pairSecurity(window.code, "browser-three")).toBeNull();
      await query("update scanner_pairing set closes_at=now() where event_slug=$1", [SLUG]);
      expect(await pairSecurity(replacement!.code, "browser-three")).toBeNull();
      const final = await startPairing(SLUG);
      await stopPairing(SLUG);
      expect(await pairSecurity(final!.code, "browser-three")).toBeNull();
      expect(await resolveScannerLink(two, b)).not.toBeNull();
    });

    it("follows event renames and revised finish times for paired phones", async () => {
      const { startPairing, pairSecurity, pairingClosesAt } =
        await import("@/features/tickets/scanner-links.server");
      const session = await startPairing(SLUG);
      const token = await pairSecurity(session!.code, "browser-abc");
      await query("update events set slug='new-door' where slug=$1", [SLUG]);
      expect(await pairingClosesAt("new-door")).toBe(session!.closesAt);
      for (const hours of [72, 36]) {
        const end = new Date(Date.now() + hours * 3600000).toISOString();
        await query("update events set ends_at=$1 where slug='new-door'", [end]);
        expect((await resolveScannerLink(token!, "browser-abc"))?.expiresAt).toBe(end);
        expect((await listScannerLinks("new-door"))[0].expiresAt).toBe(end);
      }
      await query(
        "update events set starts_at=now()-interval '3 hours',ends_at=now()-interval '1 hour' where slug='new-door'",
      );
      expect(await resolveScannerLink(token!, "browser-abc")).toBeNull();
      expect(await pairSecurity(session!.code, "browser-alt")).toBeNull();
    });

    it("enforces scheduled shifts and preserves the same token on early release", async () => {
      const { updateScannerLink, upcomingScannerStart } =
        await import("@/features/tickets/scanner-links.server");
      const startsAt = new Date(Date.now() + 3600000).toISOString();
      const expiresAt = new Date(Date.now() + 7200000).toISOString();
      const input = {
        eventSlug: SLUG,
        checkpointId: null,
        label: "Security",
        startsAt,
        expiresAt,
        permissions: { requestGuests: false },
      };
      for (const bad of ["invalid", new Date(Date.now() - 60000).toISOString(), expiresAt])
        expect((await createScannerLink({ ...input, startsAt: bad })).ok).toBe(false);
      const made = await createScannerLink(input);
      if (!made.ok) throw Error(made.error);
      const token = made.value.token;
      expect(await resolveScannerLink(token)).toBeNull();
      expect(await upcomingScannerStart(token)).toBe(startsAt);
      expect((await updateScannerLink(token, { startsAt: expiresAt })).ok).toBe(false);
      expect((await updateScannerLink(token, { permissions: { approveRequests: true } })).ok).toBe(
        true,
      );
      expect(await resolveScannerLink(token)).toBeNull();
      expect((await updateScannerLink(token, { startsAt: null })).ok).toBe(true);
      expect(await resolveScannerLink(token)).toMatchObject({
        expiresAt,
        permissions: {
          requestGuests: false,
          checkIn: true,
          addGuests: false,
          approveRequests: true,
        },
      });
      expect((await updateScannerLink(token, { startsAt })).ok).toBe(false);
      const second = await createScannerLink(input);
      if (!second.ok) throw Error(second.error);
      await revokeScannerLink(second.value.token);
      expect(await upcomingScannerStart(second.value.token)).toBeUndefined();
    });

    it("creates, resolves, and revokes a door link", async () => {
      const created = await createScannerLink({
        eventSlug: SLUG,
        checkpointId: null,
        label: "Alice — door",
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      const resolved = await resolveScannerLink(created.value.token);
      expect(resolved?.eventSlug).toBe(SLUG);
      expect(resolved?.checkpointId).toBeNull();
      expect(resolved?.lastUsedAt).toBeDefined();

      await revokeScannerLink(created.value.token);
      expect(await resolveScannerLink(created.value.token)).toBeNull();

      // Still listed for the admin, marked revoked.
      const links = await listScannerLinks(SLUG);
      expect(links).toHaveLength(1);
      expect(links[0].revokedAt).toBeDefined();
    });

    it("reports a missing event instead of failing at the foreign-key boundary", async () => {
      await expect(
        createScannerLink({
          eventSlug: "missing-event",
          checkpointId: null,
          label: "Door helper",
        }),
      ).resolves.toEqual({ ok: false, status: 404, error: "Event not found" });
    });

    it("scopes links to an existing checkpoint", async () => {
      const missing = await createScannerLink({
        eventSlug: SLUG,
        checkpointId: "nonexistent",
        label: "Caterer",
      });
      expect(missing.ok).toBe(false);

      const created = await createScannerLink({
        eventSlug: SLUG,
        checkpointId: "dinner",
        label: "Caterer",
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      expect((await resolveScannerLink(created.value.token))?.checkpointId).toBe("dinner");
    });

    it("refuses to issue a link that expires at or before now", async () => {
      for (const expiresAt of [
        new Date().toISOString(),
        new Date(Date.now() - 1000).toISOString(),
      ]) {
        await expect(
          createScannerLink({
            eventSlug: SLUG,
            checkpointId: null,
            label: "Short shift",
            expiresAt,
          }),
        ).resolves.toEqual({
          ok: false,
          status: 400,
          error: "Choose an expiry in the future",
        });
      }
    });

    it("rejects garbage tokens without touching the database", async () => {
      expect(await resolveScannerLink("not-a-token")).toBeNull();
      expect(await resolveScannerLink("scn_short")).toBeNull();
    });

    it("applies role defaults and per-link ability overrides", async () => {
      const { updateScannerLink } = await import("@/features/tickets/scanner-links.server");

      const scanner = await createScannerLink({ eventSlug: SLUG, checkpointId: null, label: "A" });
      if (!scanner.ok) throw new Error(scanner.error);
      expect(scanner.value.permissions).toEqual({
        checkIn: true,
        requestGuests: true,
        addGuests: false,
        approveRequests: false,
      });

      // Promote just one ability without changing the role.
      const boosted = await updateScannerLink(scanner.value.token, {
        permissions: { requestGuests: true, addGuests: true, approveRequests: false },
      });
      expect(boosted.ok && boosted.value.role).toBe("scanner");
      expect(boosted.ok && boosted.value.permissions.addGuests).toBe(true);
      expect(boosted.ok && boosted.value.permissions.approveRequests).toBe(false);

      // A manager stripped of approvals keeps their other defaults.
      const manager = await createScannerLink({
        eventSlug: SLUG,
        checkpointId: null,
        label: "B",
        role: "manager",
      });
      if (!manager.ok) throw new Error(manager.error);
      const restricted = await updateScannerLink(manager.value.token, {
        permissions: { requestGuests: true, addGuests: true, approveRequests: false },
      });
      expect(restricted.ok && restricted.value.permissions).toEqual({
        checkIn: true,
        requestGuests: true,
        addGuests: true,
        approveRequests: false,
      });

      // Resolution carries the effective permissions to the scanner page.
      const resolved = await resolveScannerLink(manager.value.token);
      expect(resolved?.permissions.approveRequests).toBe(false);
    });

    it("creates a view-only door link and upgrades the same token explicitly", async () => {
      const { updateScannerLink } = await import("@/features/tickets/scanner-links.server");
      const created = await createScannerLink({
        eventSlug: SLUG,
        checkpointId: null,
        label: "Venue",
        checkIn: false,
      });
      if (!created.ok) throw new Error(created.error);
      const { token, permissions } = created.value;
      expect(permissions.checkIn).toBe(false);
      await updateScannerLink(token, { permissions: { addGuests: true } });
      expect((await resolveScannerLink(token))?.permissions.checkIn).toBe(false);
      await updateScannerLink(token, { permissions: { checkIn: true } });
      expect((await resolveScannerLink(token))?.permissions.checkIn).toBe(true);
    });

    it("carries a role, defaulting to scanner", async () => {
      const scanner = await createScannerLink({ eventSlug: SLUG, checkpointId: null, label: "A" });
      const manager = await createScannerLink({
        eventSlug: SLUG,
        checkpointId: null,
        label: "B",
        role: "manager",
      });
      expect(scanner.ok && scanner.value.role).toBe("scanner");
      expect(manager.ok && manager.value.role).toBe("manager");
    });
  });

  describe("guest requests", () => {
    beforeEach(async () => {
      await seedEvent();
    });

    async function makeLink(label = "Door helper") {
      const created = await createScannerLink({ eventSlug: SLUG, checkpointId: null, label });
      if (!created.ok) throw new Error(created.error);
      return created.value;
    }

    it("raises, lists, and cancels a request", async () => {
      const link = await makeLink();
      const created = await createGuestRequest({
        eventSlug: SLUG,
        token: link.token,
        requestedBy: link.label,
        name: "Walk Up",
      });
      expect(created.ok).toBe(true);

      const own = await listGuestRequestsForToken(link.token);
      expect(own).toHaveLength(1);
      expect(own[0].status).toBe("pending");

      if (!created.ok) return;
      const cancelled = await cancelGuestRequest(created.value.id, link.token);
      expect(cancelled.ok).toBe(true);
      expect((await listGuestRequestsForToken(link.token))[0].status).toBe("cancelled");

      // Cancelling twice reports "already decided" rather than flapping.
      expect((await cancelGuestRequest(created.value.id, link.token)).ok).toBe(false);
    });

    it("approval comps a ticket exactly once under concurrent deciders", async () => {
      const link = await makeLink();
      const created = await createGuestRequest({
        eventSlug: SLUG,
        token: link.token,
        requestedBy: link.label,
        name: "Late Guest",
      });
      if (!created.ok) throw new Error(created.error);

      const decisions = await Promise.all([
        decideGuestRequest({
          eventSlug: SLUG,
          id: created.value.id,
          approve: true,
          decidedBy: "a",
        }),
        decideGuestRequest({
          eventSlug: SLUG,
          id: created.value.id,
          approve: true,
          decidedBy: "b",
        }),
      ]);
      const wins = decisions.filter((decision) => decision.ok);
      expect(wins).toHaveLength(1);

      const request = (await listGuestRequests(SLUG))[0];
      expect(request.status).toBe("approved");
      expect(request.ticketId).toBeDefined();
      const ticket = request.ticketId ? await getTicket(request.ticketId) : null;
      expect(ticket?.kind).toBe("comp");
      expect(ticket?.holderName).toBe("Late Guest");
    });

    it("decline issues nothing", async () => {
      const link = await makeLink();
      const created = await createGuestRequest({
        eventSlug: SLUG,
        token: link.token,
        requestedBy: link.label,
        name: "No Entry",
      });
      if (!created.ok) throw new Error(created.error);

      const declined = await decideGuestRequest({
        eventSlug: SLUG,
        id: created.value.id,
        approve: false,
        decidedBy: "admin",
      });
      expect(declined.ok && declined.value.status).toBe("declined");
      expect(declined.ok && declined.value.ticketId).toBeUndefined();
    });

    it("caps pending requests per link", async () => {
      const link = await makeLink();
      for (let i = 0; i < 10; i += 1) {
        const created = await createGuestRequest({
          eventSlug: SLUG,
          token: link.token,
          requestedBy: link.label,
          name: `Guest ${i}`,
        });
        expect(created.ok).toBe(true);
      }
      const over = await createGuestRequest({
        eventSlug: SLUG,
        token: link.token,
        requestedBy: link.label,
        name: "One Too Many",
      });
      expect(over.ok).toBe(false);
    });
  });

  describe("ticket holder updates", () => {
    beforeEach(async () => {
      await seedEvent();
    });

    it("changes name and email, and the new address can find the ticket", async () => {
      const issued = await issueTickets({
        eventSlug: SLUG,
        ticketTypeId: "entry",
        holderName: "Old Name",
        email: "old@example.com",
        quantity: 1,
        kind: "free",
      });
      if (!issued.ok) throw new Error(issued.error);
      const ticket = issued.value.tickets[0];

      const updated = await updateTicketHolder(ticket.id, {
        holderName: "New Name",
        email: "NEW@Example.com",
      });
      expect(updated?.holderName).toBe("New Name");
      expect(updated?.email).toBe("new@example.com");

      const found = await lookupTicketsByEmail(SLUG, "new@example.com");
      expect(found.ok && found.value.tickets.map((entry) => entry.id)).toContain(ticket.id);
      const stale = await lookupTicketsByEmail(SLUG, "old@example.com");
      expect(stale.ok && stale.value.tickets).toHaveLength(0);
    });

    it("clears an email with null and leaves it alone when undefined", async () => {
      const issued = await issueTickets({
        eventSlug: SLUG,
        ticketTypeId: "entry",
        holderName: "Keep",
        email: "keep@example.com",
        quantity: 1,
        kind: "free",
      });
      if (!issued.ok) throw new Error(issued.error);
      const ticket = issued.value.tickets[0];

      const renamed = await updateTicketHolder(ticket.id, { holderName: "Kept" });
      expect(renamed?.email).toBe("keep@example.com");

      const cleared = await updateTicketHolder(ticket.id, { email: null });
      expect(cleared?.email).toBeUndefined();
      expect(cleared?.emailHash).toBeUndefined();
    });
  });
});

describe("event message rendering", () => {
  const event = {
    slug: SLUG,
    title: "Supper Club",
    status: "published",
    startsAt: "2026-09-01T19:00:00.000Z",
    timezone: "Europe/London",
    lineup: [],
    ticketTypes: [],
    waitlistEnabled: false,
    transferable: false,
    createdAt: "",
    updatedAt: "",
  } as never;

  it("escapes HTML and splits paragraphs", () => {
    const rendered = renderEventMessage({
      event,
      subject: "Doors & details",
      body: "First <b>para</b>.\n\nSecond para.",
    });
    expect(rendered.html).toContain("Doors &amp; details");
    expect(rendered.html).toContain("First &lt;b&gt;para&lt;/b&gt;.");
    expect(rendered.html.match(/<p style/g)?.length).toBeGreaterThanOrEqual(2);
    expect(rendered.text).toContain("Second para.");
    expect(rendered.text).toContain("— milk & henny");
  });
});
