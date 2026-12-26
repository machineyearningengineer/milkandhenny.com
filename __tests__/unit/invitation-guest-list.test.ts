import { describe, expect, it } from "vitest";

import { countGuests, groupGuests, showGuests } from "@/features/invitation/guest-list";
import type { InvitationAdminView } from "@/features/invitation/types";

const signature = { typed: "x" };
const reply = (id: string, day: number) => ({
  id,
  name: id,
  email: `${id.toLowerCase()}@example.com`,
  design: "film" as const,
  signature,
  hidden: false,
  createdAt: `2026-12-0${day}T12:00:00.000Z`,
  allowed: 1,
});
const request = (id: string, day: number, more = {}) => ({
  ...reply(id, day),
  status: "waiting" as const,
  emailFailed: false,
  ...more,
});
const named = (name: string, inviter: string, day: number, more = {}) => ({
  name,
  email: `${name.toLowerCase()}@Example.com`,
  inviter,
  inviterId: inviter,
  createdAt: `2026-12-0${day}T12:00:00.000Z`,
  ...more,
});

const view: Pick<InvitationAdminView, "requests" | "replies" | "plusOnes"> = {
  replies: [reply("Ada", 1), reply("Zed", 5)],
  requests: [
    request("Kemi", 4),
    request("Omar", 3, { instagram: "omar.o" }),
    request("Nia", 2),
    request("Lost", 2, { status: "out" }),
  ],
  plusOnes: [
    named("Kemi", "Ada", 2, { relation: "my sister" }),
    named("Pia", "Ada", 3),
    // Zed naming Ada later doesn't move her, because she was in first.
    named("Ada", "Zed", 6),
  ],
};
const groups = groupGuests(view);
const show = (more = {}) =>
  showGuests(groups, { filter: "all", search: "", sort: "needs-you", ...more }).map(
    ({ guest, plusOnes, context }) =>
      `${context ? "~" : ""}${guest.name}${plusOnes.length ? `>${plusOnes.map((p) => p.name)}` : ""}`,
  );

describe("Abel's guest list", () => {
  it("puts each +1 under the person bringing them, once", () => {
    expect(show({ sort: "name" })).toEqual(["Ada>Kemi,Pia", "Lost", "Nia", "Omar", "Zed"]);
    expect(countGuests(groups)).toEqual({
      all: 7,
      waiting: 3,
      unknown: 1,
      unanswered: 1,
      in: 2,
      out: 1,
    });
  });

  it("starts with whoever has waited longest, counting their +1s", () => {
    expect(show()).toEqual(["Nia", "Omar", "Ada>Kemi,Pia", "Zed", "Lost"]);
  });

  it("keeps the guest as context when only their +1 matches", () => {
    expect(show({ filter: "waiting" })).toEqual(["Nia", "Omar", "~Ada>Kemi"]);
    expect(show({ filter: "unknown" })).toEqual(["Nia"]);
    expect(show({ search: "sister" })).toEqual(["~Ada>Kemi"]);
    expect(show({ search: "ada" })).toEqual(["Ada>Kemi,Pia"]);
    expect(show({ search: "@omar" })).toEqual(["Omar"]);
  });

  it("still lists a +1 whose guest has lost their ticket", () => {
    const orphan = groupGuests({
      replies: [],
      requests: [request("Kemi", 4)],
      plusOnes: [named("Kemi", "Ada", 2, { inviterId: undefined })],
    });
    expect(orphan).toMatchObject([{ guest: { name: "Kemi", inviter: "Ada" }, plusOnes: [] }]);
  });
});
