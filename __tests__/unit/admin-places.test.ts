import { describe, expect, it } from "vitest";

import {
  ADMIN_PLACES,
  ADMIN_SECTIONS,
  adminPlaceFor,
  findAdminPlaces,
  visibleAdminPlaces,
} from "@/features/admin/ui/admin-places";
import { canAccessAdminDestination } from "@/features/admin/ui/admin-permissions";
import { permissionsForGlobalRole } from "@/features/attendee-operations/types";

const areas = (role: Parameters<typeof permissionsForGlobalRole>[0]) => [
  ...new Set(visibleAdminPlaces(permissionsForGlobalRole(role)).map((place) => place.area)),
];

describe("admin places", () => {
  it("has a place for every view an address can name", () => {
    for (const section of ADMIN_SECTIONS)
      expect(adminPlaceFor({ section }).destination.section).toBe(section);
  });

  it("finds each place again from its own address", () => {
    for (const place of ADMIN_PLACES) expect(adminPlaceFor(place.destination).id).toBe(place.id);
  });

  it("never offers a place the person cannot open", () => {
    for (const role of ["owner", "admin", "finance", "support", "content", "auditor"] as const) {
      const permissions = permissionsForGlobalRole(role);
      for (const place of visibleAdminPlaces(permissions))
        expect(canAccessAdminDestination(place.destination, permissions)).toBe(true);
    }
  });

  it("shows each role only its own areas", () => {
    expect(areas("owner")).toEqual([
      "today",
      "events",
      "people",
      "messages",
      "content",
      "settings",
    ]);
    expect(areas("content")).toEqual(["content"]);
    expect(areas("communications")).toEqual(["today", "events", "messages", "people"]);
  });

  it("goes to the job someone types, not just to the page it is on", () => {
    const first = (query: string) => findAdminPlaces(ADMIN_PLACES, query)[0]?.id;
    expect(first("refund")).toBe("guests");
    expect(first("door")).toBe("door");
    expect(first("add")).toBe("add-guest");
    expect(first("photos")).toBe("guest-photos");
    expect(first("people")).toBe("people");
    expect(first("staff")).toBe("door");
    expect(first("scanner")).toBe("door");
    expect(first("reminders")).toBe("planned");
    expect(findAdminPlaces(ADMIN_PLACES, "zzz")).toEqual([]);
  });
});
