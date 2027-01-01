import { describe, expect, it } from "vitest";
import { boardLayout, boardSignatures } from "@/features/admin/ui/signature-board";
import type { InvitationAdminView } from "@/features/invitation/types";

describe("signature keepsake", () => {
  it("should include waiting guests and visible ticket holders only", () => {
    const guest = (typed: string) => ({ createdAt: typed, signature: { typed } });
    expect(
      boardSignatures({
        requests: [
          { ...guest("d"), status: "out" },
          { ...guest("b"), status: "waiting" },
        ],
        replies: [
          { ...guest("a"), hidden: false },
          { ...guest("c"), hidden: true },
        ],
      } as InvitationAdminView),
    ).toEqual([{ typed: "a" }, { typed: "b" }]);
  });
  it("should give every signature a unique place clear of the sticker at both sizes", () => {
    for (const height of [1920, (4243 * 1080) / 3000]) {
      for (const count of [0, 1, 10, 55, 112, 226, 251, 252, 300, 500, 1000]) {
        const { slots, logoHeight, logoY } = boardLayout(count, height);
        expect(new Set(slots.map((s) => [s.x, s.y].join())).size).toBe(count);
        expect(
          slots.every(
            (s) =>
              Math.abs(s.x - 540) >= logoHeight * 0.375 + s.width * 0.43 ||
              Math.abs(s.y - logoY) >= logoHeight / 2 + s.step * 0.4,
          ),
        ).toBe(true);
      }
    }
  });
});
