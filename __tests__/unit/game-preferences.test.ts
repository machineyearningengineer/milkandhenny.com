import { describe, expect, it } from "vitest";

import {
  coerceGamePreferences,
  gamePreferencesKey,
} from "../../features/things/shared/useGamePreferences";

describe("game preferences", () => {
  const defaults = { rounds: 5, seconds: 20, sound: true, deck: "warm-up" };

  it("namespaces by game, so two games cannot tread on each other", () => {
    expect(gamePreferencesKey("liars")).not.toBe(gamePreferencesKey("heads-up"));
    expect(gamePreferencesKey("liars")).toContain("liars");
  });

  it("keeps what it recognises and defaults the rest", () => {
    expect(coerceGamePreferences({ rounds: 9, deck: "hard" }, defaults)).toEqual({
      rounds: 9,
      seconds: 20,
      sound: true,
      deck: "hard",
    });
  });

  it("drops one bad field rather than the whole lot", () => {
    // A setting that changed type across a release must not wipe everything beside it.
    expect(coerceGamePreferences({ rounds: "nine", seconds: 40 }, defaults)).toEqual({
      rounds: 5,
      seconds: 40,
      sound: true,
      deck: "warm-up",
    });
  });

  it("shortens a string nobody could have picked", () => {
    expect(coerceGamePreferences({ deck: "x".repeat(301) }, defaults).deck).toBe("x".repeat(300));
  });

  it("survives junk in storage", () => {
    for (const junk of [null, "string", 7, [], undefined])
      expect(coerceGamePreferences(junk, defaults)).toEqual(defaults);
  });

  it("ignores keys it has never heard of", () => {
    expect(
      coerceGamePreferences({ rounds: 3, removedLastYear: true }, defaults),
    ).not.toHaveProperty("removedLastYear");
  });
});
