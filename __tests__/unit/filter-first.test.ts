import { describe, expect, it } from "vitest";

import { filterFirst } from "@/features/admin/ui/components/OutsideFilter";

describe("searching a filtered admin list", () => {
  const even = (n: number) => n % 2 === 0;
  it("puts what the filter picked first, then everything else found", () => {
    expect(filterFirst([1, 2, 3, 4], even, true)).toEqual({ rows: [2, 4, 1, 3], inside: 2 });
    expect(filterFirst([1, 3], even, true)).toEqual({ rows: [1, 3], inside: 0 });
  });
  it("only filters when nothing is searched for", () => {
    expect(filterFirst([1, 2, 3], even, false)).toEqual({ rows: [2], inside: 1 });
  });
});
