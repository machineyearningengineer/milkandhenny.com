import { matchesSearch } from "@/lib/shared/search-text";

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
  | { state: "waiting" | "out" | "withdrawn"; request: InvitationRequestView }
  | { state: "in"; reply: InvitationReplyView; brought: number }
  | { state: "unanswered"; design?: InvitationReplyView["design"] }
);

/** Somebody, and the people they're bringing. */
export type GuestGroup = { guest: ListedGuest; plusOnes: ListedGuest[] };

export const GUEST_FILTERS = [
  "all",
  "waiting",
  "unknown",
  "unanswered",
  "in",
  "withdrawn",
  "out",
] as const;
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

export const visibleGuests = ({ guest, plusOnes, context }: GuestGroup & { context?: boolean }) =>
  context ? plusOnes : [guest, ...plusOnes];

export function countGuests(groups: GuestGroup[]): Record<GuestFilter, number> {
  const people = groups.flatMap(visibleGuests);
  const count = (state: ListedGuest["state"]) =>
    people.filter((guest) => guest.state === state).length;
  return {
    all: people.length,
    waiting: count("waiting"),
    unknown: people.filter(isUnknown).length,
    unanswered: count("unanswered"),
    in: count("in"),
    withdrawn: count("withdrawn"),
    out: count("out"),
  };
}

export type GuestCriteria = {
  filter: GuestFilter;
  sort: GuestSort;
  role: "all" | "primary" | "plus";
  design: string;
  signature: "all" | "signed" | "unsigned" | "drawn" | "typed";
  from: string;
  to: string;
};

const london = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export const rsvpDate = (at: string) => london.format(new Date(at));

function matches(
  guest: ListedGuest,
  filter: GuestFilter,
  search: string,
  extra: Partial<GuestCriteria> = {},
): boolean {
  if (filter === "unknown" ? !isUnknown(guest) : filter !== "all" && guest.state !== filter)
    return false;
  const answer = "request" in guest ? guest.request : "reply" in guest ? guest.reply : undefined;
  if ((extra.role === "primary" && guest.inviter) || (extra.role === "plus" && !guest.inviter))
    return false;
  const design = guest.state === "unanswered" ? guest.design : answer?.design;
  if (extra.design && extra.design !== "all" && extra.design !== design) return false;
  const mark = answer?.signature;
  const kind =
    mark && "typed" in mark && mark.typed?.trim()
      ? "typed"
      : mark && "strokes" in mark && mark.strokes?.length
        ? "drawn"
        : "unsigned";
  if (
    extra.signature &&
    extra.signature !== "all" &&
    (extra.signature === "signed" ? kind === "unsigned" : kind !== extra.signature)
  )
    return false;
  if (extra.from || extra.to) {
    if (!answer) return false;
    const day = rsvpDate(guest.at);
    if ((extra.from && day < extra.from) || (extra.to && day > extra.to)) return false;
  }
  return matchesSearch(search, [
    guest.name,
    guest.email,
    guest.relation,
    answer?.instagram,
    answer?.phone,
  ]);
}

/** Waiting first and longest first when Abel is needed. Otherwise the latest answer first. */
const byOrder = (sort: GuestSort) => (a: ListedGuest, b: ListedGuest) => {
  if (sort === "name") return a.name.localeCompare(b.name);
  const rank = ({ state }: ListedGuest) =>
    state === "unanswered" ? 2 : state === "waiting" && sort === "needs-you" ? 0 : 1;
  const [x, y] = [rank(a), rank(b)];
  return x - y || (x === 0 ? a.at.localeCompare(b.at) : b.at.localeCompare(a.at));
};

/**
 * The groups with somebody to show. A guest who only matches through their +1 is kept as `context`,
 * and searching for a guest brings their +1s along.
 */
export function showGuests(
  groups: GuestGroup[],
  {
    filter,
    search,
    sort,
    ...extra
  }: Partial<GuestCriteria> & { filter: GuestFilter; search: string; sort: GuestSort },
): (GuestGroup & { context: boolean })[] {
  const wanted = search.trim();
  const order = byOrder(sort);
  const shown = groups.flatMap((group) => {
    const own = matches(group.guest, filter, wanted, extra);
    const named = wanted && matches(group.guest, "all", wanted);
    const plusOnes = group.plusOnes
      .filter((guest) => matches(guest, filter, named ? "" : wanted, extra))
      .sort(order);
    return own || plusOnes.length ? [{ guest: group.guest, plusOnes, context: !own }] : [];
  });
  // A guest who is only context has no say in where their +1 goes.
  const lead = (group: (typeof shown)[number]) =>
    sort === "name" && !group.context ? group.guest : visibleGuests(group).toSorted(order)[0];
  return shown.sort((a, b) => order(lead(a), lead(b)));
}

/** Who a search finds that the filters are hiding, so typing a name always finds the person. */
export function hiddenMatches(
  groups: GuestGroup[],
  shown: ReturnType<typeof showGuests>,
  { search, sort }: { search: string; sort: GuestSort },
): ReturnType<typeof showGuests> {
  if (!search.trim()) return [];
  const seen = new Set(shown.flatMap(visibleGuests).map((guest) => guest.key));
  return showGuests(groups, { filter: "all", search, sort }).flatMap(
    ({ guest, plusOnes, context }) => {
      const own = !context && !seen.has(guest.key);
      const rest = plusOnes.filter(
        (plusOne) => !seen.has(plusOne.key) && (own || matches(plusOne, "all", search)),
      );
      return own || rest.length ? [{ guest, plusOnes: rest, context: !own }] : [];
    },
  );
}

/**
 * Search can also show a matching guest's family. Only direct hits enter a bulk selection, and never
 * somebody who was moved back out of the party: they're ticked one at a time.
 */
export function matchingRequests(shown: ReturnType<typeof showGuests>, search: string) {
  return shown
    .flatMap(visibleGuests)
    .filter(
      (person) =>
        person.state === "waiting" && !person.request.wasIn && matches(person, "waiting", search),
    );
}

export function approvalSummary(groups: GuestGroup[], selected: Set<string>) {
  const guests = groups
    .flatMap(visibleGuests)
    .filter((g) => g.state === "waiting" && selected.has(g.key));
  const additional = guests.filter((g) => g.inviter).length;
  const pending = groups
    .filter((g) => selected.has(g.guest.key))
    .flatMap((g) => g.plusOnes)
    .filter((p) => p.state === "waiting" && !selected.has(p.key)).length;
  return { guests, additional, pending };
}
