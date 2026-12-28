import type { InvitationAdminView, InvitationReplyView, InvitationRequestView } from "./types";

/** One person on Abel's list, whatever stage they're at. */
export type ListedGuest = {
  key: string;
  name: string;
  email?: string;
  /** Who they are to the guest bringing them, in that guest's words. */
  relation?: string;
  /** Set when they're somebody's +1. */
  inviter?: string;
  at: string;
} & (
  | { state: "waiting" | "out"; request: InvitationRequestView }
  | { state: "in"; reply: InvitationReplyView; brought: number }
  | { state: "unanswered"; design?: InvitationReplyView["design"] }
);

/** Somebody, and the people they're bringing. */
export type GuestGroup = { guest: ListedGuest; plusOnes: ListedGuest[] };

export const GUEST_FILTERS = ["all", "waiting", "unknown", "unanswered", "in", "out"] as const;
export type GuestFilter = (typeof GUEST_FILTERS)[number];
export type GuestSort = "needs-you" | "newest" | "name";

const key = (email?: string) => email?.trim().toLowerCase() ?? "";

/** Nothing to recognise them by: no Instagram, and nobody has said who they are. */
export const isUnknown = (guest: ListedGuest) =>
  guest.state === "waiting" && !guest.request.instagram && !guest.relation;

/** Everyone once, with each +1 under the guest who named them first. */
export function groupGuests(
  view: Pick<InvitationAdminView, "requests" | "replies" | "plusOnes">,
): GuestGroup[] {
  const namedBy = new Map<string, InvitationAdminView["plusOnes"][number]>();
  for (const plusOne of view.plusOnes)
    if (!namedBy.has(key(plusOne.email))) namedBy.set(key(plusOne.email), plusOne);

  const people: ListedGuest[] = [
    ...view.replies.map((reply) => ({
      key: reply.id,
      name: reply.name,
      email: reply.email,
      at: reply.createdAt,
      state: "in" as const,
      reply,
      brought: view.plusOnes.filter(({ inviterId }) => inviterId === reply.id).length,
    })),
    ...view.requests.map((request) => ({
      key: request.id,
      name: request.name,
      email: request.email,
      at: request.createdAt,
      state: request.status,
      request,
    })),
  ];
  const answered = new Set(people.map(({ email }) => key(email)));
  for (const [email, plusOne] of namedBy)
    if (!answered.has(email))
      people.push({
        key: `named:${email}`,
        name: plusOne.name,
        email: plusOne.email,
        at: plusOne.createdAt,
        state: "unanswered",
      });

  const groups = new Map<string, GuestGroup>();
  const below: [string, ListedGuest][] = [];
  for (const person of people) {
    const plusOne = namedBy.get(key(person.email));
    // Two guests can name each other. The one who was in first stays at the top.
    const parent = people.find(
      (other) => other.key === plusOne?.inviterId && other.key !== person.key,
    );
    // The invite email uses the inviter's artwork until the +1 answers for themselves.
    if (person.state === "unanswered" && parent) {
      person.design =
        "reply" in parent
          ? parent.reply.design
          : "request" in parent
            ? parent.request.design
            : undefined;
    }
    const cameFirst = parent && plusOne && person.state === "in" && person.at < plusOne.createdAt;
    const guest =
      plusOne && !cameFirst
        ? { ...person, relation: plusOne.relation, inviter: plusOne.inviter }
        : person;
    if (parent && !cameFirst) below.push([parent.key, guest]);
    else groups.set(guest.key, { guest, plusOnes: [] });
  }
  for (const [parent, guest] of below) {
    const group = groups.get(parent);
    // A +1 who was given their own +1s: keep them at the top level, still named as somebody's.
    if (group) group.plusOnes.push(guest);
    else groups.set(guest.key, { guest, plusOnes: [] });
  }
  return [...groups.values()];
}

const everyone = ({ guest, plusOnes }: GuestGroup) => [guest, ...plusOnes];

export function countGuests(groups: GuestGroup[]): Record<GuestFilter, number> {
  const people = groups.flatMap(everyone);
  const count = (state: ListedGuest["state"]) =>
    people.filter((guest) => guest.state === state).length;
  return {
    all: people.length,
    waiting: count("waiting"),
    unknown: people.filter(isUnknown).length,
    unanswered: count("unanswered"),
    in: count("in"),
    out: count("out"),
  };
}

function matches(guest: ListedGuest, filter: GuestFilter, search: string): boolean {
  if (filter === "unknown" ? !isUnknown(guest) : filter !== "all" && guest.state !== filter)
    return false;
  const answer = "request" in guest ? guest.request : "reply" in guest ? guest.reply : undefined;
  return [guest.name, guest.email, guest.relation, answer?.instagram, answer?.phone]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .includes(search);
}

/**
 * The groups with somebody to show. A guest who only matches through their +1 is kept as `context`,
 * and searching for a guest brings their +1s along.
 */
export function showGuests(
  groups: GuestGroup[],
  { filter, search, sort }: { filter: GuestFilter; search: string; sort: GuestSort },
): (GuestGroup & { context: boolean })[] {
  const wanted = search.trim().toLowerCase().replace(/^@/, "");
  const shown = groups.flatMap((group) => {
    const own = matches(group.guest, filter, wanted);
    const named = wanted && matches(group.guest, "all", wanted);
    const plusOnes = group.plusOnes.filter((guest) => matches(guest, filter, named ? "" : wanted));
    return own || plusOnes.length ? [{ guest: group.guest, plusOnes, context: !own }] : [];
  });
  const waitingSince = (group: GuestGroup) =>
    everyone(group)
      .filter(({ state }) => state === "waiting")
      .map(({ at }) => at)
      .sort()[0];
  return shown.sort((a, b) => {
    if (sort === "name") return a.guest.name.localeCompare(b.guest.name);
    if (sort === "needs-you") {
      const [x, y] = [waitingSince(a), waitingSince(b)];
      if (x && y) return x.localeCompare(y);
      if (x || y) return x ? -1 : 1;
    }
    return b.guest.at.localeCompare(a.guest.at);
  });
}
