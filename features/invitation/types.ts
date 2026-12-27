/** The five ways the Shiny Shokoto invitation can arrive. Safe for browser and server. */
export const INVITATION_DESIGNS = ["letter", "film", "player", "ring", "cloth"] as const;
export type InvitationDesign = (typeof INVITATION_DESIGNS)[number];

/** The event the invitation's words and drawings are about. */
export const INVITATION_EVENT_SLUG = "shiny-shokoto";
/** The dancing on its own, framed by a guest's own page. */
export const DANCE_PATH = "/shiny-shokoto/dance";
export const INVITATION_PATH = "/shiny-shokoto";
export type RsvpEvent = { slug: string; path: string; title: string };
export const shinyInvitation: RsvpEvent = {
  slug: INVITATION_EVENT_SLUG,
  path: INVITATION_PATH,
  title: "Shiny Shokoto",
};
export const rsvpEvents: readonly RsvpEvent[] = [shinyInvitation];
export const managePath = (event: RsvpEvent) => event.path + "?manage=1";
export const managedEvent = (destination: string | undefined) =>
  rsvpEvents.find((event) => managePath(event) === destination);
export const MANAGE_PATH = managePath(shinyInvitation);
export const PRESENT_PATH = "/present";
/** While the date is provisional. The invitation pages say it in their own words; see docs/invitation.md. */
export const DATE_MIGHT_CHANGE = true;

export const dateNote = (eventSlug: string): string =>
  DATE_MIGHT_CHANGE && eventSlug === INVITATION_EVENT_SLUG ? " (date might change)" : "";

export function isInvitationDesign(value: unknown): value is InvitationDesign {
  return typeof value === "string" && (INVITATION_DESIGNS as readonly string[]).includes(value);
}

/** Older app versions may read a design added by a newer deployment. */
export function savedDesign(value: unknown): InvitationDesign {
  return isInvitationDesign(value) ? value : "letter";
}

/** Points run from 0 to 1 across the pad; `aspect` is the pad's width over its height. */
export type InvitationSignature =
  | { typed: string }
  | { aspect: number; strokes: [number, number][][] };

const MAX_STROKES = 120;
const MAX_POINTS = 6_000;
const round = (value: number) => Math.round(value * 1e4) / 1e4;

/** Rebuilds a signature from untrusted input, or returns null when it is not one. */
export function parseSignature(value: unknown): InvitationSignature | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;

  if (typeof record.typed === "string") {
    const typed = record.typed.replace(/\s+/g, " ").trim();
    return typed.length > 0 && typed.length <= 40 ? { typed } : null;
  }

  const { aspect, strokes } = record;
  if (typeof aspect !== "number" || !(aspect >= 0.1 && aspect <= 20)) return null;
  if (!Array.isArray(strokes) || strokes.length === 0 || strokes.length > MAX_STROKES) return null;

  let points = 0;
  const clean: [number, number][][] = [];
  for (const stroke of strokes as unknown[]) {
    if (!Array.isArray(stroke)) return null;
    points += stroke.length;
    if (points > MAX_POINTS) return null;
    const line: [number, number][] = [];
    for (const point of stroke as unknown[]) {
      if (!Array.isArray(point)) return null;
      const [x, y] = point as unknown[];
      if (typeof x !== "number" || typeof y !== "number") return null;
      if (!(x >= -0.5 && x <= 1.5 && y >= -0.5 && y <= 1.5)) return null;
      line.push([round(x), round(y)]);
    }
    if (line.length > 0) clean.push(line);
  }
  return clean.length > 0 ? { aspect: round(aspect), strokes: clean } : null;
}

/** The handle from "@abel", "abel" or a profile link. Undefined when blank, null when it isn't one. */
export function parseInstagram(value: unknown): string | null | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const handle = value
    .trim()
    .replace(/^(https?:\/\/)?(www\.|m\.)?instagram\.com\//i, "")
    .replace(/^@/, "")
    .replace(/\/?([?#].*)?$/, "")
    .toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(handle) ? handle : null;
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0]?.slice(0, 24) ?? "";
}

export const PRESENT_MIN_MINOR = 100;
export const PRESENT_MAX_MINOR = 50_000;

export function isPresentAmount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= PRESENT_MIN_MINOR &&
    value <= PRESENT_MAX_MINOR
  );
}

export type WallSignature = {
  id: string;
  name: string;
  signature: InvitationSignature;
  arrivedAt?: string;
};

export type InvitationReplyView = {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  instagram?: string;
  design: InvitationDesign;
  signature: InvitationSignature;
  hidden: boolean;
  arrivedAt?: string;
  createdAt: string;
  /** How many people they can bring. One, unless they were given a number. */
  allowed: number;
};

/** Someone who has answered but holds no ticket: waiting for a yes, or turned down. */
export type InvitationRequestView = {
  id: string;
  name: string;
  email: string;
  phone?: string;
  instagram?: string;
  design: InvitationDesign;
  signature: InvitationSignature;
  status: "waiting" | "out";
  createdAt: string;
  /** The last email to them came back, so the address is probably wrong. */
  emailFailed: boolean;
  /** The guest whose +1 this is. */
  broughtBy?: string;
};

/** Somebody a guest is bringing. Matched by email to their own answer once they send one. */
export type PlusOneView = {
  name: string;
  email: string;
  /** Who they are to the guest, in the guest's words. */
  relation?: string;
  createdAt: string;
  inviter: string;
  /** The guest's reply, while they still hold a ticket. */
  inviterId?: string;
};

export const MAX_PLUS_ONES = 5;
export const MAX_RELATION = 80;

export type WallNote = { id: string; name: string; body: string };

export type InvitationAdminView = {
  takeover: boolean;
  /** When on, an answer waits for a yes before it becomes a ticket. */
  approval: boolean;
  wallPath?: string;
  notesOpen: boolean;
  words: string[];
  notes: (WallNote & { hidden: boolean })[];
  requests: InvitationRequestView[];
  replies: InvitationReplyView[];
  plusOnes: PlusOneView[];
  /** Places left, or nothing when there is no limit to count against. */
  spaces?: number;
};

/** What the wall says between dances until someone changes it. Six of them were the boards in 2026. */
export const WALL_WORDS = [
  "First and foremost, baddies make me SHY 👉🏾👈🏾",
  "There is so much pain in the world. But not in this room.",
  "My ex said I changed but everything changed when the fire nation attacked.",
  "As a boy I always knew I wanted to grow up and buy shots for the baddies.",
  "Involve me!",
  "Lover of tings.",
  "When I push it in... when I push it in... she say...",
  "Mr Barrryyyyyyyyyyyyyyy (he wanna pay full price)",
  "I came with no shine.",
  "DJ, reload it.",
  "Put your phone down. Unless you're filming me.",
  "My therapist said open up. I said we just met, I'm shy.",
  "This is the scenario of the best case.",
  "“I wanna be more than friends.” Okay, we can be cousins.",
  "They wan spoil my innocence.",
  "Where is my husBANK?",
  "Life is short. Tell your crush how you feel and get rejected early!",
  "If Frank Ocean can make a comeback, so can you!",
  "Hear my man 🧍🏾‍♂️ 👍🏾",
  "I'd read your favourite book so I could talk to you about it.",
  "I actually like this girl/boy so much, I wish I never met her/him.",
  "I don't wanna be single lol, but it's the best thing for me rn.",
  "Beautiful gowns. She is very smart.",
  "I think we lost the art of introducing our single friends to one another.",
  "You are bigger than your faults.",
  "hbd",
  "I am not stingy, you are just not my princess.",
  "Stay a little longer... please.",
];
export const MAX_WALL_WORDS = 40;
export const MAX_WALL_LINE = 90;
export const MAX_NOTE = 90;
