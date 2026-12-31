import { createHash, randomBytes } from "node:crypto";
import type { PoolClient } from "pg";

import { query, transaction } from "@/lib/platform/postgres.server";
import { findSame } from "./same-song";
import {
  BAR_KINDS,
  LINEUP_BOARD,
  LINEUP_LIMITS,
  NIGHT_ENDS,
  NIGHT_STARTS,
  SONG_GROUPS,
  findInBank,
  parseMusicLink,
  placeInOrder,
  type BarInput,
  type BarKind,
  type LineupAction,
  type LineupBoard,
  type OwnerSongInput,
  type SlotInput,
  type SongGroup,
  type SongInput,
} from "./types";

/** A refusal whose message is written for the person reading the page. */
export class LineupError extends Error {}

/** Who is asking. The token is the DJ's private edit key; the database only stores its hash. */
export type LineupViewer = { owner: boolean; token: string | null };

const TOKEN_PATTERN = /^dj_[A-Za-z0-9_-]{32}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const LOCKED = "The line-up is locked. Ask Abel if something needs to change.";
const MIX = "That part of the night is a pre-made mix.";
const FULL_SET = `A slot can hold ${LINEUP_LIMITS.songsPerSlot} songs.`;
const NOT_YOURS = "Only that slot’s DJ can change it.";

export const isLineupToken = (value: unknown): value is string =>
  typeof value === "string" && TOKEN_PATTERN.test(value);
export const hashLineupToken = (token: string) => createHash("sha256").update(token).digest("hex");
const createToken = () => `dj_${randomBytes(24).toString("base64url")}`;

type SlotRow = {
  id: string;
  starts_at: number;
  ends_at: number;
  default_vibe: string;
  vibe: string | null;
  sound: string;
  big_moment: boolean;
  claimable: boolean;
  dj_name: string | null;
  token_hash: string | null;
};
type SongRow = {
  id: string;
  title: string;
  artist: string;
  link: string | null;
  song_group: SongGroup;
  favourite: boolean;
  must_play: boolean;
  in_mix: boolean;
  added_by_dj: boolean;
};
type BarRow = {
  id: string;
  kind: BarKind;
  label: string;
  starts_at: number;
  ends_at: number;
  note: string;
  optional: boolean;
};

/**
 * Votes for existing songs can share the board lock. Edits, new songs and
 * removals need exclusivity because they can change the board or delete songs.
 */
async function lockBoard(
  client: PoolClient,
  shared = false,
): Promise<{ locked: boolean; public_claims: boolean }> {
  const { rows } = await client.query<{ locked: boolean; public_claims: boolean }>(
    `select locked, public_claims from lineup_boards where slug = $1 for ${shared ? "share" : "update"}`,
    [LINEUP_BOARD],
  );
  if (!rows[0]) throw new LineupError("The line-up is not available right now.");
  return rows[0];
}

async function readBoard(client: PoolClient, viewer: LineupViewer): Promise<LineupBoard> {
  const boards = await client.query<{ locked: boolean; public_claims: boolean }>(
    "select locked, public_claims from lineup_boards where slug = $1",
    [LINEUP_BOARD],
  );
  if (!boards.rows[0]) throw new LineupError("The line-up is not available right now.");
  const slots = await client.query<SlotRow>(
    "select * from lineup_slots where board_slug = $1 order by starts_at, ends_at, id",
    [LINEUP_BOARD],
  );
  const bars = await client.query<BarRow>(
    "select * from lineup_bars where board_slug = $1 order by starts_at, ends_at, id",
    [LINEUP_BOARD],
  );
  const songs = await client.query<SongRow & { requests: number }>(
    "select s.*, (select count(*)::int from lineup_requests where song_id=s.id) as requests from lineup_songs s where board_slug = $1 order by list_order",
    [LINEUP_BOARD],
  );
  const requestedBy = new Map<string, string[]>();
  if (viewer.owner) {
    const { rows } = await client.query<{ song_id: string; guest: string }>(
      `select r.song_id,
   coalesce(q.name,t.holder_name,p.canonical_name,i.email_address,'Guest') as guest
   from lineup_requests r join lineup_songs s on s.id=r.song_id join event_people p on p.id=r.voter
   left join lateral(select email_address from event_person_identifiers where person_id=p.id and kind='email' and verified_at is not null and historical_until is null order by verified_at desc limit 1)i on true
   left join invitation_requests q on q.event_slug=s.board_slug and q.email=lower(i.email_address)
   left join lateral(select holder_name from tickets where event_slug=s.board_slug and lower(email)=lower(i.email_address) and status='valid' limit 1)t on true
   where s.board_slug=$1 order by r.created_at`,
      [LINEUP_BOARD],
    );
    for (const { song_id, guest } of rows) {
      const people = requestedBy.get(song_id) ?? [];
      people.push(guest);
      requestedBy.set(song_id, people);
    }
  }
  const picks = await client.query<{ slot_id: string; song_id: string }>(
    `select pick.slot_id, pick.song_id from lineup_picks as pick
       join lineup_slots as slot on slot.id = pick.slot_id
      where slot.board_slug = $1 order by pick.position, pick.song_id`,
    [LINEUP_BOARD],
  );
  const hash = viewer.token ? hashLineupToken(viewer.token) : null;
  const mine = hash ? slots.rows.find((slot) => slot.token_hash === hash) : undefined;
  return {
    publicClaims: boards.rows[0].public_claims,
    locked: boards.rows[0].locked,
    slots: slots.rows.map((slot) => ({
      id: slot.id,
      startsAt: slot.starts_at,
      endsAt: slot.ends_at,
      vibe: slot.vibe ?? slot.default_vibe,
      defaultVibe: slot.default_vibe,
      sound: slot.sound,
      bigMoment: slot.big_moment,
      claimable: slot.claimable,
      djName: slot.dj_name,
      songIds: picks.rows.filter((pick) => pick.slot_id === slot.id).map((pick) => pick.song_id),
    })),
    bars: bars.rows.map((bar) => ({
      id: bar.id,
      kind: bar.kind,
      label: bar.label,
      startsAt: bar.starts_at,
      endsAt: bar.ends_at,
      note: bar.note,
      optional: bar.optional,
    })),
    songs: songs.rows.map((song) => ({
      id: song.id,
      title: song.title,
      artist: song.artist,
      link: song.link,
      group: song.song_group,
      requests: song.requests,
      ...(viewer.owner ? { requestedBy: requestedBy.get(song.id) ?? [] } : {}),
      favourite: song.favourite,
      mustPlay: song.must_play,
      inMix: song.in_mix,
    })),
    viewer: {
      owner: viewer.owner,
      slotId: mine?.id ?? null,
      linkExpired: Boolean(viewer.token && !mine),
    },
  };
}

/** One snapshot, so a move cannot show a song in two places or none. */
export async function getLineupBoard(viewer: LineupViewer): Promise<LineupBoard> {
  return transaction(async (client) => {
    await client.query("set transaction isolation level repeatable read, read only");
    return readBoard(client, viewer);
  });
}

function text(value: unknown, max: number, label: string, required = true): string {
  const clean =
    typeof value === "string"
      ? value
          .replace(/[\p{Cc}\u200b\u202a-\u202e\u2066-\u2069\ufeff]+/gu, " ")
          .replace(/\s+/g, " ")
          .trim()
      : "";
  if (!clean && required) throw new LineupError(`Add ${label}.`);
  if ([...clean].length > max) {
    throw new LineupError(`Keep ${label} to ${max} characters or fewer.`);
  }
  return clean;
}

function times(startsAt: unknown, endsAt: unknown) {
  if (
    typeof startsAt !== "number" ||
    typeof endsAt !== "number" ||
    !Number.isInteger(startsAt) ||
    !Number.isInteger(endsAt) ||
    startsAt < NIGHT_STARTS ||
    endsAt > NIGHT_ENDS
  ) {
    throw new LineupError("Add a start and an end time.");
  }
  if (endsAt <= startsAt) throw new LineupError("The end has to be after the start.");
  return { startsAt, endsAt };
}

function songFields(song: SongInput, artistNeeded = true) {
  const link = parseMusicLink(typeof song?.link === "string" ? song.link : "");
  if (link === undefined) {
    throw new LineupError("Use a link from Spotify, Apple Music, YouTube, SoundCloud or similar.");
  }
  return {
    title: text(song?.title, LINEUP_LIMITS.title, "a song title"),
    artist: text(song?.artist, LINEUP_LIMITS.artist, "an artist", artistNeeded),
    link,
  };
}

async function findSlot(client: PoolClient, slotId: unknown): Promise<SlotRow> {
  const { rows } =
    typeof slotId === "string" && UUID_PATTERN.test(slotId)
      ? await client.query<SlotRow>(
          "select * from lineup_slots where board_slug = $1 and id = $2",
          [LINEUP_BOARD, slotId],
        )
      : { rows: [] };
  if (!rows[0]) throw new LineupError("That slot is no longer on the line-up.");
  return rows[0];
}

async function findSong(client: PoolClient, songId: unknown): Promise<SongRow> {
  const { rows } =
    typeof songId === "string" && UUID_PATTERN.test(songId)
      ? await client.query<SongRow>(
          "select * from lineup_songs where board_slug = $1 and id = $2",
          [LINEUP_BOARD, songId],
        )
      : { rows: [] };
  if (!rows[0]) throw new LineupError("That song is no longer on the list.");
  return rows[0];
}

function mayEdit(viewer: LineupViewer, slot: SlotRow): boolean {
  if (viewer.owner) return true;
  return Boolean(
    viewer.token && slot.token_hash && slot.token_hash === hashLineupToken(viewer.token),
  );
}

async function findEditableSlot(client: PoolClient, viewer: LineupViewer, slotId: unknown) {
  const slot = await findSlot(client, slotId);
  if (!mayEdit(viewer, slot)) throw new LineupError(NOT_YOURS);
  return slot;
}

/** A slot's set. A must-play stays with the slot unless another slot is playing it too. */
async function slotSongs(client: PoolClient, slotId: string) {
  const { rows } = await client.query<{ id: string; stays: boolean }>(
    `select song.id, song.must_play and not exists (
         select 1 from lineup_picks as other
          where other.song_id = song.id and other.slot_id <> pick.slot_id) as stays
       from lineup_picks as pick join lineup_songs as song on song.id = pick.song_id
      where pick.slot_id = $1 order by pick.position, song.id`,
    [slotId],
  );
  return rows;
}

async function saveSet(client: PoolClient, slotId: string, order: readonly string[]) {
  await client.query("delete from lineup_picks where slot_id = $1", [slotId]);
  await client.query(
    `insert into lineup_picks (slot_id, song_id, position)
     select $1, id, position - 1 from unnest($2::uuid[]) with ordinality as placed (id, position)`,
    [slotId, order],
  );
}

async function placeSong(
  client: PoolClient,
  song: SongRow,
  slot: SlotRow,
  index: number | null,
  from: SlotRow | null = null,
) {
  if (!slot.claimable) throw new LineupError(MIX);
  const order = placeInOrder(
    (await slotSongs(client, slot.id)).map((placed) => placed.id),
    song.id,
    index,
  );
  if (order.length > LINEUP_LIMITS.songsPerSlot) {
    throw new LineupError(FULL_SET);
  }
  if (from && from.id !== slot.id) {
    await client.query("delete from lineup_picks where slot_id = $1 and song_id = $2", [
      from.id,
      song.id,
    ]);
  }
  await saveSet(client, slot.id, order);
}

async function findSameSong(client: PoolClient, title: string, artist: string) {
  const { rows } = await client.query<SongRow>(
    `select * from lineup_songs
      where board_slug = $1 and lower(title) = lower($2) and lower(artist) = lower($3)`,
    [LINEUP_BOARD, title, artist],
  );
  return rows[0];
}

async function boardSongs(client: PoolClient) {
  const { rows } = await client.query<SongRow>(
    "select * from lineup_songs where board_slug = $1 order by list_order",
    [LINEUP_BOARD],
  );
  return rows;
}

async function insertSong(
  client: PoolClient,
  song: ReturnType<typeof songFields> & {
    group: SongGroup;
    favourite: boolean;
    mustPlay: boolean;
    inMix: boolean;
    addedByDj: boolean;
  },
): Promise<SongRow> {
  await assertRoom(client, "lineup_songs", LINEUP_LIMITS.songs, "songs");
  const { rows } = await client.query<SongRow>(
    `insert into lineup_songs (board_slug, title, artist, link, song_group, favourite, must_play, in_mix,
        added_by_dj)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning *`,
    [
      LINEUP_BOARD,
      song.title,
      song.artist,
      song.link,
      song.group,
      song.favourite,
      song.mustPlay,
      song.inMix,
      song.addedByDj,
    ],
  );
  return rows[0];
}

async function assertRoom(
  client: PoolClient,
  table: "lineup_songs" | "lineup_slots" | "lineup_bars",
  max: number,
  label: string,
) {
  const { rows } = await client.query<{ count: string }>(
    `select count(*) from ${table} where board_slug = $1`,
    [LINEUP_BOARD],
  );
  if (Number(rows[0].count) >= max) throw new LineupError(`The board is full at ${max} ${label}.`);
}

/** Empties a slot and stops its edit link. A must-play stays so that it is not lost. */
async function releaseSlot(client: PoolClient, slotId: string) {
  const songs = await slotSongs(client, slotId);
  await saveSet(
    client,
    slotId,
    songs.filter((song) => song.stays).map((song) => song.id),
  );
  await client.query(
    `update lineup_slots
        set dj_name = null, token_hash = null, vibe = null, updated_at = now() where id = $1`,
    [slotId],
  );
}

/**
 * Moves a DJ, their title, their songs and their edit link. If someone is already in the other
 * slot the two swap. Must-plays, and anything lined up in an open slot, stay where they are.
 */
async function moveClaim(client: PoolClient, from: SlotRow, to: SlotRow) {
  if (!from.dj_name) throw new LineupError("Nobody has that slot yet.");
  if (from.id === to.id) return;
  if (!to.claimable) throw new LineupError(MIX);
  const swap = Boolean(to.dj_name);
  const leaving = await slotSongs(client, from.id);
  const waiting = await slotSongs(client, to.id);
  // The hash is unique, so both slots let go before either takes the other's.
  await client.query("update lineup_slots set token_hash = null where id = any($1::uuid[])", [
    [from.id, to.id],
  ]);
  for (const [slot, claim] of [
    [to, from],
    [from, to],
  ] as const) {
    await client.query(
      `update lineup_slots
          set dj_name = $2, token_hash = $3, vibe = $4, updated_at = now() where id = $1`,
      [slot.id, claim.dj_name, claim.token_hash, claim.vibe],
    );
  }
  // Both slots may hold the same song, so a set never lists it twice.
  const set = (...parts: { id: string }[][]) => [
    ...new Set(parts.flatMap((part) => part.map((song) => song.id))),
  ];
  const stays = (song: (typeof waiting)[number]) => song.stays || !swap;
  await saveSet(
    client,
    to.id,
    set(
      waiting.filter(stays),
      leaving.filter((song) => !song.stays),
    ),
  );
  await saveSet(
    client,
    from.id,
    set(
      leaving.filter((song) => song.stays),
      waiting.filter((song) => !stays(song)),
    ),
  );
}

async function saveSlot(
  client: PoolClient,
  slotId: string | null,
  input: SlotInput,
  initial?: Extract<LineupAction, { type: "save-slot" }>["initial"],
) {
  const { startsAt, endsAt } = times(input?.startsAt, input?.endsAt);
  const vibe = text(input.vibe, LINEUP_LIMITS.vibe, "a vibe");
  const sound = text(input.sound, LINEUP_LIMITS.sound, "the sound", false);
  const djName = text(input.djName, LINEUP_LIMITS.name, "a name", false) || null;
  const bigMoment = input.bigMoment === true;
  const claimable = input.claimable !== false;
  if (!claimable && djName)
    throw new LineupError("A pre-made mix has no DJ. Undo the claim first.");
  if (!slotId) {
    await assertRoom(client, "lineup_slots", LINEUP_LIMITS.slots, "slots");
    await client.query(
      `insert into lineup_slots
         (board_slug, starts_at, ends_at, default_vibe, sound, big_moment, dj_name, claimable)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [LINEUP_BOARD, startsAt, endsAt, vibe, sound, bigMoment, djName, claimable],
    );
    return;
  }
  const slot = await findSlot(client, slotId);
  if (
    initial &&
    (initial.djName !== slot.dj_name ||
      initial.sound !== slot.sound ||
      initial.vibe !== (slot.vibe ?? slot.default_vibe))
  )
    throw new LineupError("This slot changed. Reopen settings to see the latest details.");
  if (slot.dj_name && !djName) {
    throw new LineupError("Use “undo claim” to empty this slot.");
  }
  // Abel edits the title on show: the DJ's own if they set one, otherwise the default.
  await client.query(
    `update lineup_slots
        set starts_at = $2, ends_at = $3, sound = $4, big_moment = $5, dj_name = $6,
            default_vibe = case when vibe is null then $7 else default_vibe end,
            vibe = case when vibe is null then null else $7 end,
            claimable = $8, updated_at = now()
      where id = $1`,
    [slot.id, startsAt, endsAt, sound, bigMoment, djName, vibe, claimable],
  );
  if (!claimable) await saveSet(client, slot.id, []);
}

async function saveBar(client: PoolClient, barId: string | null, input: BarInput) {
  const { startsAt, endsAt } = times(input?.startsAt, input?.endsAt);
  if (!BAR_KINDS.some((kind) => kind.id === input.kind)) throw new LineupError("Choose a kind.");
  const values = [
    LINEUP_BOARD,
    input.kind,
    text(input.label, LINEUP_LIMITS.name, "a name"),
    startsAt,
    endsAt,
    text(input.note, LINEUP_LIMITS.note, "the note", false),
    input.optional === true,
  ];
  if (!barId) {
    await assertRoom(client, "lineup_bars", LINEUP_LIMITS.bars, "bars");
    await client.query(
      `insert into lineup_bars (board_slug, kind, label, starts_at, ends_at, note, optional)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      values,
    );
    return;
  }
  if (!UUID_PATTERN.test(barId)) throw new LineupError("That bar is no longer on the line-up.");
  const { rowCount } = await client.query(
    `update lineup_bars
        set kind = $2, label = $3, starts_at = $4, ends_at = $5, note = $6, optional = $7
      where board_slug = $1 and id = $8`,
    [...values, barId],
  );
  if (!rowCount) throw new LineupError("That bar is no longer on the line-up.");
}

async function saveSong(client: PoolClient, songId: string | null, input: OwnerSongInput) {
  const song = songFields(input);
  if (!SONG_GROUPS.some((group) => group.id === input.group)) {
    throw new LineupError("Choose a genre.");
  }
  const same = await findSameSong(client, song.title, song.artist);
  if (same && same.id !== songId) throw new LineupError(`${same.title} is already on the list.`);
  const favourite = input.favourite === true;
  const mustPlay = input.mustPlay === true;
  const inMix = input.inMix === true;
  if (!songId) {
    await insertSong(client, {
      ...song,
      group: input.group,
      favourite,
      mustPlay,
      inMix,
      addedByDj: false,
    });
    return;
  }
  const existing = await findSong(client, songId);
  await client.query(
    `update lineup_songs
        set title = $2, artist = $3, link = $4, song_group = $5, favourite = $6,
            must_play = $7, in_mix = $8
      where id = $1`,
    [existing.id, song.title, song.artist, song.link, input.group, favourite, mustPlay, inMix],
  );
}

async function applyAction(client: PoolClient, viewer: LineupViewer, action: LineupAction) {
  switch (action.type) {
    case "place-song": {
      const slot = await findEditableSlot(client, viewer, action.slotId);
      const index = Number.isInteger(action.index) ? action.index : null;
      const from = action.fromSlotId
        ? await findEditableSlot(client, viewer, action.fromSlotId)
        : null;
      return placeSong(client, await findSong(client, action.songId), slot, index, from);
    }
    case "return-song": {
      const slot = await findEditableSlot(client, viewer, action.slotId);
      const song = await findSong(client, action.songId);
      const { rowCount } = await client.query(
        "delete from lineup_picks where slot_id = $1 and song_id = $2",
        [slot.id, song.id],
      );
      // An extra song leaves the shared list with the last DJ who wanted it.
      if (rowCount && song.added_by_dj && !viewer.owner) {
        await client.query(
          `delete from lineup_songs where id = $1
              and not exists (select 1 from lineup_picks where song_id = $1) and not exists(select 1 from lineup_requests where song_id=$1)`,
          [song.id],
        );
      }
      return;
    }
    case "add-songs": {
      const slot = await findEditableSlot(client, viewer, action.slotId);
      if (!slot.claimable) throw new LineupError(MIX);
      if (!Array.isArray(action.songs) || action.songs.length === 0) {
        throw new LineupError("Add a song title.");
      }
      if (action.songs.length > LINEUP_LIMITS.songsPerSlot) throw new LineupError(FULL_SET);
      const bank = await client.query<SongRow>(
        "select * from lineup_songs where board_slug = $1 order by list_order",
        [LINEUP_BOARD],
      );
      const order = (await slotSongs(client, slot.id)).map((song) => song.id);
      for (const input of action.songs) {
        const fields = songFields(input, false);
        let song = findInBank(bank.rows, fields);
        if (!song) {
          song = await insertSong(client, {
            ...fields,
            group: "added",
            favourite: false,
            mustPlay: false,
            inMix: false,
            addedByDj: true,
          });
          bank.rows.push(song);
        }
        if (!order.includes(song.id)) order.push(song.id);
      }
      if (order.length > LINEUP_LIMITS.songsPerSlot) throw new LineupError(FULL_SET);
      return saveSet(client, slot.id, order);
    }
    case "edit-detail": {
      const slot = await findEditableSlot(client, viewer, action.slotId);
      const { field, before, value } = action;
      const changed = new LineupError(
        "That changed on another device. Check the latest version and try again.",
      );
      if (field === "djName" && slot.claimable) {
        if ((slot.dj_name ?? "") !== before) throw changed;
        await client.query("update lineup_slots set dj_name=$2, updated_at=now() where id=$1", [
          slot.id,
          text(value, LINEUP_LIMITS.name, "a DJ name"),
        ]);
      } else if (field === "sound" && typeof value === "string") {
        if (slot.sound !== before) throw changed;
        await client.query("update lineup_slots set sound=$2, updated_at=now() where id=$1", [
          slot.id,
          text(value, LINEUP_LIMITS.sound, "a note", false),
        ]);
      } else if (field === "vibe") {
        if ((slot.vibe ?? slot.default_vibe) !== before) throw changed;
        const title = text(value, LINEUP_LIMITS.vibe, "a set title");
        if (slot.dj_name)
          await client.query(
            "update lineup_slots set vibe=nullif($2, default_vibe), updated_at=now() where id=$1",
            [slot.id, title],
          );
        else
          await client.query(
            "update lineup_slots set default_vibe=$2, updated_at=now() where id=$1",
            [slot.id, title],
          );
      } else throw new LineupError("Choose a set detail.");
      return;
    }
    case "save-set": {
      const slot = await findEditableSlot(client, viewer, action.slotId);
      if (!slot.dj_name) throw new LineupError("Nobody has that slot yet.");
      const vibe = text(action.vibe, LINEUP_LIMITS.vibe, "a vibe", false);
      await client.query(
        "update lineup_slots set dj_name = $2, vibe = $3, updated_at = now() where id = $1",
        [
          slot.id,
          text(action.djName, LINEUP_LIMITS.name, "your name"),
          vibe && vibe !== slot.default_vibe ? vibe : null,
        ],
      );
      return;
    }
    case "release-slot":
      return releaseSlot(client, (await findEditableSlot(client, viewer, action.slotId)).id);
  }

  if (!viewer.owner) throw new LineupError("Only Abel can change that.");
  switch (action.type) {
    case "save-slot":
      return saveSlot(client, action.slotId, action.slot, action.initial);
    case "delete-slot": {
      const slot = await findSlot(client, action.slotId);
      if (slot.dj_name) throw new LineupError("Undo the claim before you delete this slot.");
      await releaseSlot(client, slot.id);
      await client.query("delete from lineup_slots where id = $1", [slot.id]);
      return;
    }
    case "move-claim": {
      const from = await findSlot(client, action.fromSlotId);
      const to = await findSlot(client, action.toSlotId);
      if (
        action.expectedNames &&
        (from.dj_name !== action.expectedNames[0] || to.dj_name !== action.expectedNames[1])
      )
        throw new LineupError("The line-up changed. Check the DJs and try again.");
      return moveClaim(client, from, to);
    }
    case "save-bar":
      return saveBar(client, action.barId, action.bar);
    case "delete-bar":
      await client.query("delete from lineup_bars where board_slug = $1 and id::text = $2", [
        LINEUP_BOARD,
        action.barId,
      ]);
      return;
    case "save-song":
      return saveSong(client, action.songId, action.song);
    case "delete-song":
      await client.query("delete from lineup_songs where id = $1", [
        (await findSong(client, action.songId)).id,
      ]);
      return;
    case "set-public-claims":
      await client.query("update lineup_boards set public_claims = $2 where slug = $1", [
        LINEUP_BOARD,
        action.enabled === true,
      ]);
      return;
    case "set-locked":
      await client.query("update lineup_boards set locked = $2 where slug = $1", [
        LINEUP_BOARD,
        action.locked === true,
      ]);
      return;
    default:
      throw new LineupError("That change is not supported.");
  }
}

export async function editLineup(viewer: LineupViewer, action: LineupAction): Promise<LineupBoard> {
  const updated = await transaction(async (client) => {
    const board = await lockBoard(client);
    if (board.locked && !viewer.owner) throw new LineupError(LOCKED);
    await applyAction(client, viewer, action);
    return readBoard(client, viewer);
  });
  snapshot = undefined;
  return updated;
}

/** Gives an open slot to the first person to ask. The key is returned once and never stored. */
export async function claimLineupSlot(
  viewer: LineupViewer,
  input: { slotId: string; name: string; vibe: string },
): Promise<{ board: LineupBoard; token: string }> {
  const name = text(input.name, LINEUP_LIMITS.name, "your name");
  const vibe = text(input.vibe, LINEUP_LIMITS.vibe, "a vibe", false);
  return transaction(async (client) => {
    const board = await lockBoard(client);
    if (board.locked && !viewer.owner) throw new LineupError(LOCKED);
    if (!board.public_claims && !viewer.owner)
      throw new LineupError("Abel is arranging the sets. Let him know what you’d like to play.");
    if (viewer.token) {
      const { rows } = await client.query(
        "select 1 from lineup_slots where board_slug = $1 and token_hash = $2",
        [LINEUP_BOARD, hashLineupToken(viewer.token)],
      );
      if (rows[0]) {
        throw new LineupError(
          "You already have a slot. Give it up first, or ask Abel to move you.",
        );
      }
    }
    const slot = await findSlot(client, input.slotId);
    if (!slot.claimable) throw new LineupError(MIX);
    if (slot.dj_name) {
      throw new LineupError(`${slot.dj_name} got there first. Pick another open slot.`);
    }
    const token = createToken();
    await client.query(
      `update lineup_slots
          set dj_name = $2, token_hash = $3, vibe = $4, updated_at = now() where id = $1`,
      [slot.id, name, hashLineupToken(token), vibe && vibe !== slot.default_vibe ? vibe : null],
    );
    return { board: await readBoard(client, { ...viewer, token }), token };
  });
}

/** A new edit link for a DJ who lost theirs, or whom Abel added by name. The old one stops. */
export async function issueLineupLink(
  viewer: LineupViewer,
  slotId: string,
): Promise<{ board: LineupBoard; token: string }> {
  if (!viewer.owner) throw new LineupError("Only Abel can change that.");
  return transaction(async (client) => {
    await lockBoard(client);
    const slot = await findSlot(client, slotId);
    if (!slot.dj_name) throw new LineupError("Add the DJ’s name first.");
    const token = createToken();
    await client.query(
      "update lineup_slots set token_hash = $2, updated_at = now() where id = $1",
      [slot.id, hashLineupToken(token)],
    );
    return { board: await readBoard(client, viewer), token };
  });
}

// Share only public counts and credits. One in-flight query serves a burst of
// readers on this process. Other replicas catch up within one second.
type Track = { id: string; t: string; a: string; n: number };
let snapshot: { expires: number; rows: Promise<Track[]> } | undefined;
function totals() {
  if (snapshot && snapshot.expires > Date.now()) return snapshot.rows;
  const rows = query<Track>(
    `
    select s.id, s.title as t, s.artist as a, count(r.voter)::int as n
    from lineup_songs s left join lineup_requests r on r.song_id=s.id
    where s.board_slug=$1 group by s.id order by n desc, s.list_order
  `,
    [LINEUP_BOARD],
  );
  snapshot = { expires: Date.now() + 1000, rows };
  rows.catch(() => {
    if (snapshot?.rows === rows) snapshot = undefined;
  });
  return rows;
}

export async function songCloud(voter: string | null) {
  const [songs, picks] = await Promise.all([
    totals(),
    voter
      ? query<{ song_id: string }>("select song_id from lineup_requests where voter=$1", [voter])
      : [],
  ]);
  const mine = new Set(picks.map((p) => p.song_id));
  return songs.map((song) => ({ ...song, mine: mine.has(song.id) }));
}

export async function requestSong(voter: string, body: Record<string, unknown>) {
  const id = await transaction(async (client) => {
    const board = await lockBoard(client, body.id !== undefined && body.remove !== true);
    if (board.locked) throw new LineupError("Requests are closed. You can still browse the songs.");
    let song: SongRow | undefined;
    if (body.id !== undefined) song = await findSong(client, body.id);
    else {
      const title = text(body.title, LINEUP_LIMITS.title, "a song title"),
        artist = text(body.artist, LINEUP_LIMITS.artist, "an artist");
      if (/https?:|www\.|@/i.test(title + " " + artist))
        throw new LineupError("Just a song title and artist, no links or handles.");
      song = findSame(await boardSongs(client), { title, artist });
      if (!song) {
        const { rows } = await client.query<{ total: number }>(
          "select count(*)::int as total from lineup_requests r join lineup_songs s on s.id=r.song_id where voter=$1 and s.song_group='requests'",
          [voter],
        );
        if (rows[0].total >= 10)
          throw new LineupError("You’ve added ten tracks. Vote for songs already here.");
        song = await insertSong(client, {
          title,
          artist,
          link: null,
          group: "requests",
          favourite: false,
          mustPlay: false,
          inMix: false,
          addedByDj: false,
        });
      }
    }
    if (body.remove === true && body.id) {
      await client.query("delete from lineup_requests where song_id=$1 and voter=$2", [
        song.id,
        voter,
      ]);
      await client.query(
        `delete from lineup_songs where id=$1 and song_group='requests' and not favourite and not must_play and not in_mix
 and not exists(select 1 from lineup_requests where song_id=$1) and not exists(select 1 from lineup_picks where song_id=$1)`,
        [song.id],
      );
    } else
      await client.query(
        "insert into lineup_requests(song_id,voter) values($1,$2) on conflict do nothing",
        [song.id, voter],
      );
    return song.id;
  });
  snapshot = undefined;
  return { id, songs: await songCloud(voter) };
}
