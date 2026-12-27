import { describe, expect, it } from "vitest";

import { findSame } from "@/features/lineup/same-song";
import {
  buildTimeline,
  findInBank,
  formatRange,
  formatTime,
  fromTimeInput,
  parseMusicLink,
  placeInOrder,
  readSongLines,
  toTimeInput,
  type LineupBar,
  type LineupSlot,
} from "@/features/lineup/types";

const slot = (id: string, startsAt: number, endsAt: number): LineupSlot => ({
  id,
  startsAt,
  endsAt,
  vibe: id,
  defaultVibe: id,
  sound: "",
  bigMoment: false,
  claimable: true,
  djName: null,
  songIds: [],
});
const bar = (id: string, startsAt: number, endsAt: number): LineupBar => ({
  id,
  kind: "mc",
  label: "MC",
  startsAt,
  endsAt,
  note: "",
  optional: false,
});

describe("line-up times", () => {
  it("should carry a night across midnight in both directions", () => {
    for (const [input, minutes, label] of [
      ["22:00", 1320, "10:00pm"],
      ["00:00", 1440, "12:00am"],
      ["01:00", 1500, "1:00am"],
      ["12:00", 720, "12:00pm"],
    ] as const) {
      expect(fromTimeInput(input)).toBe(minutes);
      expect(toTimeInput(minutes)).toBe(input);
      expect(formatTime(minutes)).toBe(label);
    }
    expect(fromTimeInput("12:00", true)).toBe(2160);
    expect(fromTimeInput("")).toBeNull();
    expect(fromTimeInput("25:00")).toBeNull();
    expect(formatRange(1410, 1590)).toBe("11:30pm–2:30am");
    expect(formatRange(1500, 1520)).toBe("1:00–1:20am");
  });
});

describe("line-up timeline", () => {
  it("should cut a bar at slot edges and place it by time inside each row", () => {
    const rows = buildTimeline(
      [slot("a", 1380, 1410), slot("b", 1410, 1440)],
      [bar("sax", 1395, 1415)],
    );
    expect(rows.map((row) => row.segments[0])).toMatchObject([
      { top: 50, height: 50, starts: true, ends: false },
      { top: 0, starts: false, ends: true },
    ]);
    expect(rows[1].segments[0].height).toBeCloseTo(100 / 6);
  });

  it("should show stretches without a DJ instead of closing the gap", () => {
    const rows = buildTimeline(
      [slot("late", 1440, 1470), slot("early", 1380, 1410)],
      [bar("mc", 1350, 1500)],
    );
    expect(rows.map((row) => [row.slot?.id ?? null, row.startsAt, row.endsAt])).toEqual([
      [null, 1350, 1380],
      ["early", 1380, 1410],
      [null, 1410, 1440],
      ["late", 1440, 1470],
      [null, 1470, 1500],
    ]);
  });
});

describe("line-up songs", () => {
  it("should place a song by index, without duplicating one already there", () => {
    expect(placeInOrder(["a", "b", "c"], "c", 0)).toEqual(["c", "a", "b"]);
    expect(placeInOrder(["a", "b", "c"], "a", 1)).toEqual(["b", "a", "c"]);
    expect(placeInOrder(["a"], "z", null)).toEqual(["a", "z"]);
    expect(placeInOrder(["a"], "z", 99)).toEqual(["a", "z"]);
  });

  it("should read a pasted list one song per line", () => {
    const read = (text: string) =>
      readSongLines(text).map((song) => [song.title, song.artist, song.link]);
    expect(
      read(`1. Gasolina - Daddy Yankee 3:12
• Yo Voy – Zion & Lennox

Pilé by Mauvais Djo
Jogodo\tWizkid
Untitled
Gasolina - Daddy Yankee
New One - Someone https://youtu.be/x
https://open.spotify.com/track/1`),
    ).toEqual([
      ["Gasolina", "Daddy Yankee", ""],
      ["Yo Voy", "Zion & Lennox", ""],
      ["Pilé", "Mauvais Djo", ""],
      ["Jogodo", "Wizkid", ""],
      ["Untitled", "", ""],
      ["New One", "Someone", "https://youtu.be/x"],
      ["", "", "https://open.spotify.com/track/1"],
    ]);
  });

  it("should match a typed song to the bank without guessing between two", () => {
    const bank = [
      { title: "Hold You (Hold Yuh)", artist: "Gyptian" },
      { title: "Jogodo", artist: "Wizkid & Asake" },
      { title: "Charger", artist: "One" },
      { title: "Charger", artist: "Two" },
    ];
    const find = (title: string, artist = "") => findInBank(bank, { title, artist });
    expect(find("hold you", "gyptian")).toBe(bank[0]);
    expect(find("Asake", "Jogodo")).toBe(bank[1]);
    expect(find("jogodo")).toBe(bank[1]);
    expect(find("Charger")).toBeUndefined();
    expect(find("Charger", "Two")).toBe(bank[3]);
    expect(find("Jogodo", "Somebody Else")).toBeUndefined();
  });

  it("should only accept https links to known music sites", () => {
    expect(parseMusicLink("  ")).toBeNull();
    expect(parseMusicLink("open.spotify.com/track/1")).toBe("https://open.spotify.com/track/1");
    expect(parseMusicLink("http://youtu.be/x")).toBe("https://youtu.be/x");
    for (const bad of [
      "javascript:alert(1)",
      "https://spotify.com.evil.example/x",
      "https://notspotify.com/x",
      "https://spotify.com@evil.example/x",
      "https://user:pass@spotify.com/x",
      `https://spotify.com/${"x".repeat(300)}`,
    ]) {
      expect(parseMusicLink(bad), bad).toBeUndefined();
    }
  });
});

describe("the same song, typed differently", () => {
  const songs = [
    { title: "Amapiano", artist: "Asake & Olamide" },
    { title: "Ojuelegba", artist: "Wizkid" },
    { title: "4 Kampé", artist: "Joé Dwèt Filé" },
    { title: "Chop My Money (I Don't Care)", artist: "P-Square ft. May D" },
    { title: "BELE", artist: "Mahoota, Vetkuk, Mark Khoza, Candy Flow RSA and others" },
    { title: "Slip & Slide", artist: "Masicka & Di Genius" },
    { title: "Essence", artist: "Wizkid" },
  ];
  it.each([
    ["amapiano", "asake", "Amapiano"],
    ["Amapaino", "Olamide", "Amapiano"],
    ["Ojuelgba", "Wizkidd", "Ojuelegba"],
    ["4 kampe", "joe dwet file", "4 Kampé"],
    ["Chop my money I dont care", "P Square", "Chop My Money (I Don't Care)"],
    ["slip and slide", "Masicka", "Slip & Slide"],
    ["Essence (feat. Tems)", "Wizkid x Tems", "Essence"],
  ])("should find %s by %s", (title, artist, found) => {
    expect(findSame(songs, { title, artist })?.title).toBe(found);
  });
  it.each([
    ["Amapiano", "Davido"],
    ["Essence (Remix)", "Wizkid"],
    ["5 Kampé", "Joé Dwèt Filé"],
    ["Bella", "Mahoota"],
    ["Joro", "Wizkid"],
  ])("should keep %s by %s as its own song", (title, artist) => {
    expect(findSame(songs, { title, artist })).toBeUndefined();
  });
});
