import type { PersonGameHistoryItem, PersonGameStats } from "@/features/person-games/types";
import type { PersonalPitchSummary } from "@/features/things/pitches/types";
import type { AchievementProgress } from "@/features/achievements/types";
import type { AccountCredit } from "@/features/credits/types";

import { rsvpEvents } from "@/features/invitation/types";
export type AttendeeAccount = {
  rsvps: Array<{ slug: string; title: string; href: string; waiting: boolean }>;
  name: string | null;
  gameHistory: PersonGameHistoryItem[];
  gameStats: PersonGameStats[];
  achievements: AchievementProgress[];
  credits: AccountCredit[];
  emails: Array<{ id: string; masked: string; verifiedAt: string }>;
  pitches: PersonalPitchSummary[];
  tickets: Array<{
    id: string;
    publicId: string;
    orderId: string;
    eventSlug: string;
    eventTitle: string;
    holderName: string;
    status: string;
    startsAt: string;
    teamName?: string;
    teamColourKey?: import("@/lib/shared/team-palette").TeamColourKey;
    personallyClaimed: boolean;
    managesOrder: boolean;
  }>;
  ticketOperations: {
    incomingAssignments: AttendeeTicketOperation[];
    incomingTransfers: AttendeeTicketOperation[];
    outgoingAssignments: AttendeeTicketOperation[];
    outgoingTransfers: AttendeeTicketOperation[];
    returnRequests: Array<AttendeeTicketOperation & { canCancel: boolean }>;
  };
  access: Array<{
    kind: "global" | "event";
    label: string;
    eventSlug?: string;
    status: string;
    expiresAt?: string;
    href?: string;
  }>;
  fileTransfers: {
    canCreate: boolean;
    available: boolean;
    items: Array<{
      id: string;
      title: string;
      fileCount: number;
      createdAt: string;
      expiresAt: string;
    }>;
  };
};

export type AttendeeTicketOperation = {
  id: string;
  ticketId: string;
  eventSlug: string;
  eventTitle: string;
  status: string;
  expiresAt: string;
};

export type AttendeeTicketIdentity = {
  account: { name: string | null } | null;
  /** Theirs; bought with their email and nobody's yet; on someone else's account; or nobody's. */
  standing: "yours" | "bought" | "taken" | "open";
};

export function safeReturnTo(value: unknown): string {
  if (typeof value !== "string") return "/my";
  const trimmed = value.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    trimmed.length > 500 ||
    [...trimmed].some((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint < 32 || codePoint === 127;
    })
  ) {
    return "/my";
  }
  let pathname: string;
  try {
    pathname = new URL(trimmed, "https://return.invalid").pathname;
  } catch {
    return "/my";
  }
  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(pathname);
  } catch {
    return "/my";
  }
  if (
    decodedPathname.startsWith("//") ||
    decodedPathname.includes("\\") ||
    [...decodedPathname].some((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint < 32 || codePoint === 127;
    })
  ) {
    return "/my";
  }
  const allowed =
    rsvpEvents.some((event) => decodedPathname === event.path) ||
    decodedPathname === "/songs" ||
    decodedPathname === "/" ||
    [
      "/my",
      "/action",
      "/upload",
      "/admin",
      "/events",
      "/ticket",
      "/t",
      "/things",
      "/pics",
      "/words",
      "/vault",
      "/surveys",
      "/best-dressed",
      "/party",
      "/icebreaker",
      "/pitch-night",
    ].some((prefix) => decodedPathname === prefix || decodedPathname.startsWith(`${prefix}/`));
  return allowed ? trimmed : "/my";
}

export function attendeeSignInHref(returnTo: unknown): string {
  return `/access?returnTo=${encodeURIComponent(safeReturnTo(returnTo))}`;
}

export const SONG_RETURN = "/songs?resume=1";
