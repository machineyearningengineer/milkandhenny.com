import { describe, expect, it } from "vitest";

import {
  approvalSummary,
  matchingRequests,
  countGuests,
  groupGuests,
  hiddenMatches,
  showGuests,
} from "@/features/invitation/guest-list";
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
  wasIn: false,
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
      withdrawn: 0,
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

  it("orders a +1 by their own name and date when their guest is only context", () => {
    const list = groupGuests({
      replies: [reply("Zed", 1)],
      requests: [request("Bola", 8), request("Cara", 5), request("Dami", 6)],
      plusOnes: [named("Bola", "Zed", 2)],
    });
    const order = (sort: "name" | "newest" | "needs-you") =>
      showGuests(list, { filter: "waiting", search: "", sort }).map(
        ({ guest, plusOnes, context }) => (context ? plusOnes[0] : guest).name,
      );
    expect(order("name")).toEqual(["Bola", "Cara", "Dami"]);
    expect(order("newest")).toEqual(["Bola", "Dami", "Cara"]);
    expect(order("needs-you")).toEqual(["Cara", "Dami", "Bola"]);
  });

  it("finds whoever was searched for, even when the filters hide them", () => {
    const find = (search: string, more = {}) => {
      const options = { filter: "all", sort: "name", search, ...more } as const;
      const shown = showGuests(groups, options);
      return hiddenMatches(groups, shown, options).map(
        ({ guest, plusOnes, context }) =>
          `${context ? "~" : ""}${guest.name}${plusOnes.length ? `>${plusOnes.map((p) => p.name)}` : ""}`,
      );
    };
    expect(find("nia", { design: "ring" })).toEqual(["Nia"]);
    expect(find("nia", { filter: "in" })).toEqual(["Nia"]);
    expect(find("kemi", { design: "ring" })).toEqual(["~Ada>Kemi"]);
    // Already on show, or never searched for.
    expect(find("nia")).toEqual([]);
    expect(find("", { design: "ring" })).toEqual([]);
    expect(find("nobody", { design: "ring" })).toEqual([]);
  });

  it("finds a name without its accents, hyphens or the words between", () => {
    const list = groupGuests({
      replies: [],
      requests: [request("Ṣọlá Adé", 1), request("Som E-Agwu", 2)],
      plusOnes: [],
    });
    const find = (search: string) =>
      showGuests(list, { filter: "all", sort: "name", search }).map(({ guest }) => guest.name);
    expect(find("sola")).toEqual(["Ṣọlá Adé"]);
    expect(find("Ṣọlá")).toEqual(["Ṣọlá Adé"]);
    expect(find("som agwu")).toEqual(["Som E-Agwu"]);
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

describe("filtered approvals", () => {
  const options = { filter: "all", sort: "name", search: "" } as const;
  it("keeps context out of a batch, including matches on an inviter's name", () => {
    const family = groupGuests({
      requests: [request("Ada", 1), request("Kemi", 2)],
      replies: [],
      plusOnes: [named("Kemi", "Ada", 1)],
    });
    for (const search of ["Ada", "Kemi"]) {
      const shown = showGuests(family, { ...options, search });
      expect(matchingRequests(shown, search).map((g) => g.name)).toEqual([search]);
    }
    expect(approvalSummary(family, new Set(["Ada"]))).toMatchObject({ additional: 0, pending: 1 });
    expect(approvalSummary(family, new Set(["Ada", "Kemi"]))).toMatchObject({
      additional: 1,
      pending: 0,
    });
  });
  it("combines status, type, design, signature and inclusive London dates", () => {
    const options2 = {
      ...options,
      filter: "waiting",
      signature: "typed",
      role: "plus",
      design: "film",
      from: "2026-12-04",
      to: "2026-12-04",
    } as const;
    expect(show(options2)).toEqual(["~Ada>Kemi"]);
    expect(show({ ...options2, design: "ring" })).toEqual([]);
    expect(show({ ...options2, role: "primary" })).toEqual([]);
    expect(show({ signature: "unsigned" })).toEqual(["~Ada>Pia"]);
    expect(show({ signature: "drawn" })).toEqual([]);
    const summer = groupGuests({
      requests: [
        request("June", 1, {
          createdAt: "2026-05-31T23:30:00Z",
          signature: { aspect: 1, strokes: [[[0, 0]]] },
        }),
      ],
      replies: [],
      plusOnes: [],
    });
    expect(showGuests(summer, { ...options, from: "2026-06-01", signature: "drawn" })).toHaveLength(
      1,
    );
    expect(showGuests(summer, { ...options, to: "2026-05-31" })).toHaveLength(0);
  });
  it("leaves anyone who was in before out of select all", () => {
    const list = groupGuests({
      replies: [],
      requests: [request("Nia", 1), request("Omar", 2, { wasIn: true })],
      plusOnes: [],
    });
    const picked = matchingRequests(showGuests(list, options), "").map((g) => g.name);
    expect(picked).toEqual(["Nia"]);
    expect(approvalSummary(list, new Set(["Omar"])).guests).toHaveLength(1);
  });
  it("only selects waiting answers, even when unanswered +1s and declined guests are visible", () => {
    expect(matchingRequests(showGuests(groups, options), "").map((g) => g.name)).toEqual([
      "Kemi",
      "Nia",
      "Omar",
    ]);
  });
});
