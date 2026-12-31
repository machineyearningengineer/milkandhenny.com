import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import {
  claimLineupSlot,
  editLineup,
  getLineupBoard,
  requestSong,
  songCloud,
  issueLineupLink,
  type LineupViewer,
} from "@/features/lineup/lineup.server";
import {
  readSongLines,
  slotsPlaying,
  songsInSlot,
  type LineupAction,
  type LineupBoard,
} from "@/features/lineup/types";
import { query } from "@/lib/platform/postgres.server";
import { applySchema, closeDatabase, describeWithDatabase } from "../helpers/postgres";

const guest: LineupViewer = { owner: false, token: null };
const abel: LineupViewer = { owner: true, token: null };

describeWithDatabase("line-up board (postgres)", () => {
  beforeAll(applySchema);
  afterAll(closeDatabase);
  beforeEach(async () => {
    await query("delete from lineup_songs where added_by_dj");
    await query("delete from lineup_picks");
    await query(
      `insert into lineup_picks (slot_id, song_id)
       select slot.id, song.id from lineup_slots as slot, lineup_songs as song
        where slot.big_moment and song.must_play`,
    );
    await query("update lineup_slots set dj_name = null, token_hash = null, vibe = null");
    await query("update lineup_boards set locked = false, public_claims = true");
  });

  const at = (board: LineupBoard, startsAt: number) => {
    const slot = board.slots.find((candidate) => candidate.startsAt === startsAt);
    if (!slot) throw new Error(`No slot at ${startsAt}`);
    return slot;
  };
  const song = (board: LineupBoard, title: string) => {
    const found = board.songs.find((candidate) => candidate.title === title);
    if (!found) throw new Error(`No song called ${title}`);
    return found;
  };
  const titles = (board: LineupBoard, slotId: string) =>
    songsInSlot(
      board,
      board.slots.find((slot) => slot.id === slotId)!,
    ).map((entry) => entry.title);
  const claim = async (startsAt: number, name: string) => {
    const slotId = at(await getLineupBoard(guest), startsAt).id;
    const claimed = await claimLineupSlot(guest, { slotId, name, vibe: "" });
    return { slotId, viewer: { owner: false, token: claimed.token }, ...claimed };
  };

  it("lets Abel reserve assignments without closing requests or taking away DJ access", async () => {
    const dj = await claim(1410, "DJ One");
    const action = { type: "set-public-claims", enabled: false } as const;
    await expect(editLineup(guest, action)).rejects.toThrow("Only Abel");
    const board = await editLineup(abel, action);
    expect(board).toMatchObject({ locked: false, publicClaims: false });
    await expect(claim(1380, "DJ Two")).rejects.toThrow("arranging");
    expect((await getLineupBoard(dj.viewer)).viewer.slotId).toBe(dj.slotId);
    await editLineup(abel, { ...action, enabled: true });
    await claim(1380, "DJ Two");
  });

  it("should start with a mix, eight open slots, the bars and a public board free of private fields", async () => {
    const board = await getLineupBoard(guest);
    expect(board.slots.map((slot) => [slot.startsAt, slot.endsAt, slot.claimable])).toEqual([
      [1320, 1380, false],
      ...Array.from({ length: 8 }, (_, index) => [1380 + index * 30, 1410 + index * 30, true]),
    ]);
    expect(board.slots.every((slot) => slot.djName === null)).toBe(true);
    expect(board.songs.filter((entry) => entry.inMix)).toHaveLength(8);
    expect(board.bars.map((bar) => [bar.kind, bar.startsAt, bar.endsAt, bar.optional])).toEqual([
      ["sax", 1395, 1415, true],
      ["mc", 1410, 1590, false],
      ["dance", 1500, 1502, false],
      ["sax", 1500, 1520, false],
    ]);
    expect(titles(board, at(board, 1500).id)).toEqual(["Take All My Money"]);
    expect(board.songs.filter((entry) => entry.group === "jersey-club")).toEqual([]);

    const { board: claimed } = await claim(1410, "DJ One");
    expect(JSON.stringify(claimed)).not.toMatch(/token|hash|added/i);
  });

  it("should give a contested slot to one person and tell everyone else who has it", async () => {
    const slotId = at(await getLineupBoard(guest), 1380).id;
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, index) =>
        claimLineupSlot(guest, { slotId, name: `DJ ${index}`, vibe: "" }),
      ),
    );
    const winners = results.filter((result) => result.status === "fulfilled");
    expect(winners).toHaveLength(1);
    const holder = at(await getLineupBoard(guest), 1380).djName;
    expect(at(winners[0].value.board, 1380).djName).toBe(holder);
    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason.message).toBe(`${holder} got there first. Pick another open slot.`);
      }
    }
  });

  it("should let two DJs plan the same song and show both of them", async () => {
    const one = await claim(1410, "DJ One");
    const two = await claim(1440, "DJ Two");
    const songId = song(one.board, "Gasolina").id;
    await Promise.all(
      [one, two].map((dj) =>
        editLineup(dj.viewer, { type: "place-song", songId, slotId: dj.slotId, index: null }),
      ),
    );
    let board = await getLineupBoard(guest);
    const djs = () => slotsPlaying(board, song(board, "Gasolina")).map((slot) => slot.djName);
    expect(djs()).toEqual(["DJ One", "DJ Two"]);

    board = await editLineup(two.viewer, { type: "return-song", songId, slotId: two.slotId });
    expect(djs()).toEqual(["DJ One"]);
  });

  it("should keep a shared extra song until its last DJ lets go, and never lose a must-play", async () => {
    const one = await claim(1410, "DJ One");
    const two = await claim(1500, "DJ Two");
    const extra = { title: "Brand New", artist: "Someone", link: "" };
    await editLineup(one.viewer, { type: "add-songs", slotId: one.slotId, songs: [extra] });
    let board = await editLineup(two.viewer, {
      type: "add-songs",
      slotId: two.slotId,
      songs: [extra],
    });
    const songId = song(board, "Brand New").id;
    board = await editLineup(one.viewer, { type: "return-song", songId, slotId: one.slotId });
    expect(titles(board, two.slotId)).toEqual(["Take All My Money", "Brand New"]);
    board = await editLineup(two.viewer, { type: "return-song", songId, slotId: two.slotId });
    expect(board.songs.some((entry) => entry.id === songId)).toBe(false);

    // DJ One planned the must-play too, so it leaves with them but not with the last DJ.
    const mustPlay = song(board, "Take All My Money").id;
    await editLineup(one.viewer, {
      type: "place-song",
      songId: mustPlay,
      slotId: one.slotId,
      index: null,
    });
    await editLineup(one.viewer, { type: "release-slot", slotId: one.slotId });
    board = await editLineup(two.viewer, { type: "release-slot", slotId: two.slotId });
    expect(titles(board, one.slotId)).toEqual([]);
    expect(titles(board, two.slotId)).toEqual(["Take All My Money"]);
  });

  it("should move and swap sets that share a song without listing it twice", async () => {
    const one = await claim(1410, "DJ One");
    const two = await claim(1440, "DJ Two");
    const place = (dj: typeof one, title: string) =>
      editLineup(dj.viewer, {
        type: "place-song",
        songId: song(dj.board, title).id,
        slotId: dj.slotId,
        index: null,
      });
    await place(one, "Gasolina");
    await place(one, "Yo Voy");
    await place(two, "Gasolina");
    let board = await editLineup(abel, {
      type: "move-claim",
      fromSlotId: one.slotId,
      toSlotId: two.slotId,
    });
    expect(titles(board, two.slotId)).toEqual(["Gasolina", "Yo Voy"]);
    expect(titles(board, one.slotId)).toEqual(["Gasolina"]);

    // Abel drags one song across: it leaves the first set instead of being copied.
    board = await editLineup(abel, {
      type: "place-song",
      songId: song(board, "Yo Voy").id,
      slotId: one.slotId,
      index: 0,
      fromSlotId: two.slotId,
    });
    expect(titles(board, one.slotId)).toEqual(["Yo Voy", "Gasolina"]);
    expect(titles(board, two.slotId)).toEqual(["Gasolina"]);
  });

  it("should let a DJ edit their own slot and nobody else’s", async () => {
    const one = await claim(1410, "DJ One");
    const two = await claim(1440, "DJ Two");
    const songId = song(one.board, "Gasolina").id;
    await editLineup(two.viewer, { type: "place-song", songId, slotId: two.slotId, index: null });

    const intrusions: LineupAction[] = [
      {
        type: "place-song",
        songId: song(one.board, "Yo Voy").id,
        slotId: two.slotId,
        index: null,
      },
      { type: "return-song", songId, slotId: two.slotId },
      {
        type: "place-song",
        songId,
        slotId: one.slotId,
        index: null,
        fromSlotId: two.slotId,
      },
      { type: "save-set", slotId: two.slotId, djName: "Mine now", vibe: "" },
      { type: "release-slot", slotId: two.slotId },
      {
        type: "add-songs",
        slotId: two.slotId,
        songs: [{ title: "New", artist: "Someone", link: "" }],
      },
    ];
    const before = await getLineupBoard(guest);
    for (const viewer of [one.viewer, guest, { owner: false, token: "dj_wrong" }]) {
      for (const action of intrusions) {
        await expect(editLineup(viewer, action), action.type).rejects.toThrow(
          "Only that slot’s DJ can change it.",
        );
      }
    }
    expect(await getLineupBoard(guest)).toEqual(before);
  });

  it("should keep every organiser change behind the admin sign-in", async () => {
    const one = await claim(1410, "DJ One");
    const songId = song(one.board, "Gasolina").id;
    const organiser: LineupAction[] = [
      {
        type: "save-slot",
        slotId: one.slotId,
        slot: {
          startsAt: 1410,
          endsAt: 1470,
          vibe: "Longer",
          sound: "",
          bigMoment: false,
          claimable: true,
          djName: "DJ One",
        },
      },
      { type: "delete-slot", slotId: at(one.board, 1440).id },
      { type: "move-claim", fromSlotId: one.slotId, toSlotId: at(one.board, 1500).id },
      { type: "save-bar", barId: null, bar: { ...one.board.bars[0], label: "Me" } },
      { type: "delete-bar", barId: one.board.bars[0].id },
      {
        type: "save-song",
        songId,
        song: {
          title: "Changed",
          artist: "Changed",
          link: "",
          group: "warm-up",
          favourite: true,
          mustPlay: true,
          inMix: false,
        },
      },
      { type: "delete-song", songId },
      { type: "set-locked", locked: true },
    ];
    const before = await getLineupBoard(guest);
    for (const action of organiser) {
      await expect(editLineup(one.viewer, action), action.type).rejects.toThrow(
        "Only Abel can change that.",
      );
    }
    await expect(issueLineupLink(one.viewer, one.slotId)).rejects.toThrow(
      "Only Abel can change that.",
    );
    expect(await getLineupBoard(guest)).toEqual(before);
  });

  it("should let a DJ order, remove and add songs, reusing one already on the list", async () => {
    const one = await claim(1380, "DJ One");
    const act = (action: LineupAction) => editLineup(one.viewer, action);
    for (const title of ["Gasolina", "Yo Voy", "Dale Don Dale"]) {
      await act({
        type: "place-song",
        songId: song(one.board, title).id,
        slotId: one.slotId,
        index: null,
      });
    }
    let board = await act({
      type: "place-song",
      songId: song(one.board, "Dale Don Dale").id,
      slotId: one.slotId,
      index: 0,
    });
    expect(titles(board, one.slotId)).toEqual(["Dale Don Dale", "Gasolina", "Yo Voy"]);

    board = await act({
      type: "return-song",
      songId: song(one.board, "Gasolina").id,
      slotId: one.slotId,
    });
    expect(titles(board, one.slotId)).toEqual(["Dale Don Dale", "Yo Voy"]);

    const count = board.songs.length;
    board = await act({
      type: "add-songs",
      slotId: one.slotId,
      songs: [{ title: "quiero bailar", artist: "IVY QUEEN", link: "" }],
    });
    expect(board.songs).toHaveLength(count);
    expect(titles(board, one.slotId)).toEqual(["Dale Don Dale", "Yo Voy", "Quiero Bailar"]);

    board = await act({
      type: "add-songs",
      slotId: one.slotId,
      songs: [{ title: "Brand New", artist: "Someone", link: "https://youtu.be/x" }],
    });
    expect(song(board, "Brand New").group).toBe("added");
    expect(titles(board, one.slotId)).toContain("Brand New");
    board = await act({
      type: "return-song",
      songId: song(board, "Brand New").id,
      slotId: one.slotId,
    });
    expect(board.songs).toHaveLength(count);
  });

  it("should add a pasted list in order, matching the bank and saving all or nothing", async () => {
    const one = await claim(1380, "DJ One");
    const add = (text: string) =>
      editLineup(one.viewer, {
        type: "add-songs",
        slotId: one.slotId,
        songs: readSongLines(text),
      });
    const before = one.board.songs.length;
    let board = await add("1. Daddy Yankee - gasolina\n2. Brand New - Someone\nPile\nJust A Title");
    expect(titles(board, one.slotId)).toEqual(["Gasolina", "Brand New", "Pilé", "Just A Title"]);
    expect(board.songs).toHaveLength(before + 2);
    // The same list again changes nothing.
    board = await add("Gasolina\nJust A Title\nbrand new by someone");
    expect(titles(board, one.slotId)).toHaveLength(4);
    expect(board.songs).toHaveLength(before + 2);

    await expect(
      add(Array.from({ length: 38 }, (_, index) => `Song ${index} - DJ`).join("\n")),
    ).rejects.toThrow("40 songs");
    expect((await getLineupBoard(guest)).songs).toHaveLength(before + 2);
  });

  it("should reject blank, oversized and unsafe input", async () => {
    const slotId = at(await getLineupBoard(guest), 1410).id;
    const input = { slotId, name: "DJ", vibe: "" };
    await expect(claimLineupSlot(guest, { ...input, name: " \u200b " })).rejects.toThrow(
      "Add your name.",
    );
    await expect(claimLineupSlot(guest, { ...input, name: "x".repeat(41) })).rejects.toThrow("40");
    await expect(claimLineupSlot(guest, { ...input, vibe: "x".repeat(41) })).rejects.toThrow("40");
    const one = await claim(1410, "DJ One");
    await expect(
      editLineup(one.viewer, {
        type: "add-songs",
        slotId,
        songs: [{ title: "T", artist: "A", link: "https://evil.example" }],
      }),
    ).rejects.toThrow("Use a link from");
  });

  it("should stop DJs but not Abel while the board is locked", async () => {
    const one = await claim(1410, "DJ One");
    await editLineup(abel, { type: "set-locked", locked: true });
    await expect(
      editLineup(one.viewer, { type: "release-slot", slotId: one.slotId }),
    ).rejects.toThrow("locked");
    await expect(claim(1440, "DJ Two")).rejects.toThrow("locked");
    const board = await editLineup(abel, { type: "release-slot", slotId: one.slotId });
    expect(at(board, 1410).djName).toBeNull();
  });

  it("should keep one slot per edit link", async () => {
    const one = await claim(1410, "DJ One");
    await expect(
      claimLineupSlot(one.viewer, {
        slotId: at(one.board, 1440).id,
        name: "DJ One",
        vibe: "",
      }),
    ).rejects.toThrow("You already have a slot.");
  });

  it("should undo a claim, close its link and leave must-plays in place", async () => {
    const one = await claim(1500, "DJ One");
    await editLineup(one.viewer, {
      type: "place-song",
      songId: song(one.board, "Gratitude").id,
      slotId: one.slotId,
      index: 0,
    });
    const board = await editLineup(abel, { type: "release-slot", slotId: one.slotId });
    expect(at(board, 1500)).toMatchObject({ djName: null, vibe: "SHINY SHOKOTO" });
    expect(titles(board, one.slotId)).toEqual(["Take All My Money"]);
    expect((await getLineupBoard(one.viewer)).viewer).toEqual({
      owner: false,
      slotId: null,
      linkExpired: true,
    });
    await expect(
      editLineup(one.viewer, { type: "save-set", slotId: one.slotId, djName: "Back", vibe: "" }),
    ).rejects.toThrow("Only that slot’s DJ");
  });

  it("should move a DJ with their link, vibe and songs, and swap two DJs", async () => {
    const one = await claim(1410, "DJ One");
    const target = at(one.board, 1500).id;
    await editLineup(one.viewer, {
      type: "save-set",
      slotId: one.slotId,
      djName: "DJ One",
      vibe: "My night",
    });
    await editLineup(one.viewer, {
      type: "place-song",
      songId: song(one.board, "Gasolina").id,
      slotId: one.slotId,
      index: null,
    });
    let board = await editLineup(abel, {
      type: "move-claim",
      fromSlotId: one.slotId,
      toSlotId: target,
    });
    expect(at(board, 1410)).toMatchObject({ djName: null, vibe: "Bashment ting" });
    expect(at(board, 1500)).toMatchObject({ djName: "DJ One", vibe: "My night" });
    expect(titles(board, target)).toEqual(["Take All My Money", "Gasolina"]);
    expect((await getLineupBoard(one.viewer)).viewer.slotId).toBe(target);

    const two = await claim(1410, "DJ Two");
    await editLineup(two.viewer, {
      type: "place-song",
      songId: song(board, "Yo Voy").id,
      slotId: two.slotId,
      index: null,
    });
    board = await editLineup(abel, {
      type: "move-claim",
      fromSlotId: target,
      toSlotId: two.slotId,
    });
    expect(at(board, 1410).djName).toBe("DJ One");
    expect(at(board, 1500).djName).toBe("DJ Two");
    expect(titles(board, two.slotId)).toEqual(["Gasolina"]);
    expect(titles(board, target)).toEqual(["Take All My Money", "Yo Voy"]);
    expect((await getLineupBoard(one.viewer)).viewer.slotId).toBe(two.slotId);
    expect((await getLineupBoard(two.viewer)).viewer.slotId).toBe(target);
  });

  it("should keep the mix unclaimable, lend out its songs, and let Abel reopen the hour", async () => {
    const start = await getLineupBoard(abel);
    const mix = at(start, 1320);
    await expect(claim(1320, "DJ One")).rejects.toThrow("pre-made mix");
    const one = await claim(1380, "DJ One");
    await expect(
      editLineup(abel, { type: "move-claim", fromSlotId: one.slotId, toSlotId: mix.id }),
    ).rejects.toThrow("pre-made mix");

    const songId = song(start, "ONOME").id;
    let board = await editLineup(one.viewer, {
      type: "place-song",
      songId,
      slotId: one.slotId,
      index: null,
    });
    expect(slotsPlaying(board, song(board, "ONOME")).map((slot) => slot.startsAt)).toEqual([
      1320, 1380,
    ]);

    const slot = { ...mix, endsAt: 1350, claimable: true, djName: "" };
    await editLineup(abel, { type: "save-slot", slotId: mix.id, slot });
    board = (await claim(1320, "DJ Two")).board;
    expect(at(board, 1320).djName).toBe("DJ Two");
    await expect(
      editLineup(abel, {
        type: "save-slot",
        slotId: mix.id,
        slot: { ...slot, claimable: false, djName: "DJ Two" },
      }),
    ).rejects.toThrow("Undo the claim first");
    await editLineup(abel, { type: "release-slot", slotId: mix.id });
    board = await editLineup(abel, {
      type: "save-slot",
      slotId: mix.id,
      slot: { ...mix, djName: "" },
    });
    expect(at(board, 1320)).toEqual(mix);
  });

  it("should replace a lost edit link and stop the old one", async () => {
    const one = await claim(1410, "DJ One");
    const { token } = await issueLineupLink(abel, one.slotId);
    expect((await getLineupBoard({ owner: false, token })).viewer.slotId).toBe(one.slotId);
    expect((await getLineupBoard(one.viewer)).viewer.slotId).toBeNull();
  });

  it("should let Abel edit times, bars and songs", async () => {
    const { slots, bars, songs } = await getLineupBoard(abel);
    const edit = (action: LineupAction) => editLineup(abel, action);
    const slotInput = {
      startsAt: 1620,
      endsAt: 1650,
      vibe: "Extra",
      sound: "",
      bigMoment: false,
      claimable: true,
      djName: "",
    };
    await expect(
      edit({ type: "save-slot", slotId: null, slot: { ...slotInput, endsAt: 1620 } }),
    ).rejects.toThrow("after the start");
    let board = await edit({ type: "save-slot", slotId: null, slot: slotInput });
    board = await edit({ type: "delete-slot", slotId: at(board, 1620).id });
    expect(board.slots).toEqual(slots);

    const mc = bars.find((bar) => bar.kind === "mc")!;
    board = await edit({ type: "save-bar", barId: mc.id, bar: { ...mc, endsAt: 1620 } });
    expect(board.bars.find((bar) => bar.id === mc.id)?.endsAt).toBe(1620);
    await edit({ type: "save-bar", barId: mc.id, bar: mc });

    const input = {
      link: "",
      group: "jersey-club",
      favourite: true,
      mustPlay: true,
      inMix: false,
    } as const;
    await expect(
      edit({
        type: "save-song",
        songId: null,
        song: { ...input, title: "GASOLINA", artist: "daddy yankee" },
      }),
    ).rejects.toThrow("already on the list");
    board = await edit({
      type: "save-song",
      songId: null,
      song: { ...input, title: "Jersey", artist: "Someone" },
    });
    expect(song(board, "Jersey")).toMatchObject({ mustPlay: true, group: "jersey-club" });
    board = await edit({ type: "delete-song", songId: song(board, "Jersey").id });
    expect(board.songs).toEqual(songs);
  });
  it("shares demand with DJs and keeps requesters private to the owner", async () => {
    await editLineup(abel, { type: "set-public-claims", enabled: false });
    const people = await query<{ id: string }>(
      "insert into event_people(canonical_name) values ('Ada'),('Grace') returning id",
    );
    const [a, b] = people;
    const info = { title: "New sound", artist: "The Test" };
    const first = await requestSong(a.id, info);
    const again = await requestSong(a.id, { title: "new SOUND", artist: "The Test" });
    expect(again.id).toBe(first.id);
    const slip = await requestSong(a.id, { title: "New sounnd!", artist: "the test ft. Somebody" });
    expect(slip.id).toBe(first.id);
    expect(again.songs.find((track) => track.id === first.id)).toMatchObject({ mine: true, n: 1 });
    await requestSong(b.id, { id: first.id });
    const publicView = await songCloud(null);
    expect(publicView.find((track) => track.id === first.id)).toEqual({
      id: first.id,
      t: info.title,
      a: info.artist,
      mine: false,
      n: 2,
    });
    const dj = song(await getLineupBoard(guest), info.title);
    expect(dj.requests).toBe(2);
    expect(dj.requestedBy).toBeUndefined();
    expect(song(await getLineupBoard(abel), info.title).requestedBy).toEqual(["Ada", "Grace"]);
    await requestSong(a.id, { id: first.id, remove: true });
    expect((await songCloud(a.id)).find((t) => t.id === first.id)).toMatchObject({
      mine: false,
      n: 1,
    });
    await requestSong(b.id, { id: first.id, remove: true });
    expect((await songCloud(null)).find((t) => t.id === first.id)).toBeUndefined();
  });

  it("counts concurrent votes once per person and isolates picks across a shared snapshot", async () => {
    const people = await query<{ id: string }>(
      "insert into event_people(canonical_name) select 'Guest '||i from generate_series(1,32) i returning id",
    );
    const track = (await getLineupBoard(guest)).songs[0]!;
    const voters = people.slice(0, 30);
    await Promise.all(
      [...voters, ...voters].map((person) => requestSong(person.id, { id: track.id })),
    );
    const views = await Promise.all([
      songCloud(null),
      songCloud(voters[0]!.id),
      songCloud(people[31]!.id),
    ]);
    expect(views.map((view) => view.find((t) => t.id === track.id))).toMatchObject([
      { n: 30, mine: false },
      { n: 30, mine: true },
      { n: 30, mine: false },
    ]);
    await editLineup(abel, { type: "set-locked", locked: true });
    await expect(requestSong(people[31]!.id, { id: track.id })).rejects.toThrow("closed");
    await query("delete from event_people where id=any($1::uuid[])", [people.map((p) => p.id)]);
  });
  it("keeps notes with their time, rejects stale edits and limits a DJ to their own set", async () => {
    const one = await claim(1380, "First");
    const two = await claim(1410, "Second");
    const old = at(one.board, 1380);
    const note = {
      type: "edit-detail",
      slotId: one.slotId,
      field: "sound",
      before: old.sound,
      value: "Wait for the sax",
    } as const;
    await expect(editLineup(two.viewer, note)).rejects.toThrow("Only that slot");
    await editLineup(one.viewer, note);
    await expect(editLineup(abel, note)).rejects.toThrow("changed");
    await editLineup(abel, {
      type: "edit-detail",
      slotId: one.slotId,
      field: "djName",
      before: "First",
      value: "New name",
    });
    const move = { type: "move-claim", fromSlotId: one.slotId, toSlotId: two.slotId } as const;
    await expect(editLineup(abel, { ...move, expectedNames: ["First", "Second"] })).rejects.toThrow(
      "changed",
    );
    const next = await editLineup(abel, { ...move, expectedNames: ["New name", "Second"] });
    expect(at(next, 1380)).toMatchObject({ djName: "Second", sound: note.value });
    expect(at(next, 1410).djName).toBe("New name");
    await editLineup(abel, { ...note, before: note.value, value: old.sound });
  });
});
