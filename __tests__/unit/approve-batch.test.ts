import { describe, expect, it, vi } from "vitest";

import { approveEach, batchProblems, type BatchAnswer } from "@/features/admin/ui/approve-batch";

const guests = ["Ada", "Bola", "Chi", "Dayo", "Efe"].map((name) => ({
  id: name,
  name,
  email: `${name}@example.com`,
}));
const yes: BatchAnswer = { ok: true, status: 200, emailed: true };
const answers = (given: Record<string, BatchAnswer>) =>
  vi.fn(async ({ name }: { name: string }) => given[name] ?? yes);

describe("letting several guests in", () => {
  it("carries on past somebody who can't be let in, and names them", async () => {
    const changed = { ok: false, status: 409, error: "This RSVP changed." };
    const approve = answers({ Bola: changed, Dayo: changed, Efe: { ...yes, emailed: false } });
    const result = await approveEach(guests, approve);
    expect(approve).toHaveBeenCalledTimes(5);
    expect(result).toMatchObject({ approved: 3, unsent: 1, tried: 5 });
    expect(batchProblems(result, 5)).toBe(
      "Not let in: Bola, Dayo. This RSVP changed. 1 ticket email didn't send.",
    );
  });

  it("stops at once when signed out", async () => {
    const approve = answers({ Bola: { ok: false, status: 401, error: "Sign in again." } });
    const result = await approveEach(guests, approve);
    expect(approve).toHaveBeenCalledTimes(2);
    expect(batchProblems(result, 5)).toBe(
      "Not let in: Bola. Sign in again. Stopped there, so 3 more weren't tried.",
    );
  });

  it("rides out one dropped connection but not three in a row", async () => {
    const once = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(yes);
    expect(await approveEach(guests, once)).toMatchObject({ approved: 4, tried: 5 });
    const down = vi.fn().mockRejectedValue(new Error("Offline"));
    expect(await approveEach(guests, down)).toMatchObject({ approved: 0, tried: 3 });
  });

  it("has nothing to say when everybody is in", async () => {
    expect(batchProblems(await approveEach(guests, answers({})), 5)).toBe("");
  });
});
