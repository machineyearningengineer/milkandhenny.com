import { describe, expect, it } from "vitest";
import { adminReturnTo } from "@/features/admin/ui/admin-auth-state";

describe("admin sign-in return", () => {
  it("keeps the admin view that asked for sign-in", () => {
    expect(adminReturnTo("/admin?view=operations&ticket=abc")).toBe(
      "/admin?view=operations&ticket=abc",
    );
    expect(adminReturnTo("/admin/editor?slug=hello")).toBe("/admin/editor?slug=hello");
    expect(adminReturnTo("/things/pitches/present")).toBe("/things/pitches/present");
  });
  it("drops sign-in state and never leaves the admin pages", () => {
    expect(adminReturnTo("/admin?view=events&auth=failed&next=%2Fadmin")).toBe(
      "/admin?view=events",
    );
    for (const value of ["/my", "/administrator", "/admin/../my", "//evil.example", null])
      expect(adminReturnTo(value)).toBe("/admin");
  });
});
