import { describe, it, expect, vi } from "vitest";
import { designBatch, dealDesign } from "@/features/invitation/deal.server";
import { INVITATION_DESIGNS } from "@/features/invitation/types";
import { designCounts } from "@/features/invitation/store.server";

vi.mock("@/features/invitation/store.server", () => ({ designCounts: vi.fn() }));
const totals = (batch: string[]) =>
  INVITATION_DESIGNS.map((d) => batch.filter((x) => x === d).length);
describe("invitation mix", () => {
  it("should keep an even mix within four replies", () => {
    expect(totals(designBatch({ letter: 4 }))).toEqual([3, 3, 3, 3, 3]);
  });
  it("should shift one slot from the leader and follow a change of leader", () => {
    expect(totals(designBatch({ letter: 64, film: 48, player: 55, ring: 55, cloth: 52 }))).toEqual([
      2, 4, 3, 3, 3,
    ]);
    expect(totals(designBatch({ film: 5, player: 1, ring: 1, cloth: 1 }))).toEqual([4, 2, 3, 3, 3]);
  });
  it("should reserve distinct slots across concurrent refills", async () => {
    vi.mocked(designCounts).mockResolvedValue({});
    const batch = await Promise.all(Array.from({ length: 45 }, () => dealDesign()));
    expect(totals(batch)).toEqual([9, 9, 9, 9, 9]);
    expect(designCounts).toHaveBeenCalledTimes(3);
  });
});
