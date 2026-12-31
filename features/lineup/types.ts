/** The Shiny Shokoto line-up and song board. Safe for browser and server. */
export const LINEUP_BOARD = "shiny-shokoto";
export const LINEUP_PATH = "/shiny-shokoto/lineup";
/** Redirects to the board. Browsers carry an edit link's `#edit=` part across the redirect. */
export const LINEUP_SHORT_PATH = "/lineup";
/** The private edit link carries its key after the #, so it never reaches a server log. */
export const LINEUP_EDIT_FRAGMENT = "edit=";

export const LINEUP_LIMITS = {
  name: 40,
  vibe: 40,
  sound: 60,
  title: 100,
  artist: 120,
  link: 300,
  note: 60,
  songsPerSlot: 40,
  songs: 400,
  slots: 24,
  bars: 24,
} as const;

export const SONG_GROUPS = [
  { id: "warm-up", label: "Warm-up" },
  { id: "old-school", label: "Old-school afrobeats" },
  { id: "reggaeton", label: "Reggaeton" },
  { id: "bashment", label: "Bashment" },
  { id: "afrobeats", label: "Afrobeats now" },
  { id: "francophone", label: "Francophone" },
  { id: "amapiano", label: "Asake and amapiano" },
  { id: "3-step", label: "3-step and afro house" },
  { id: "gqom", label: "Gqom and house" },
  { id: "jersey-club", label: "Jersey club" },
  { id: "singalong", label: "Singalong" },
  { id: "requests", label: "Guest requests" },
  { id: "added", label: "Added by DJs" },
] as const;
export type SongGroup = (typeof SONG_GROUPS)[number]["id"];

export const BAR_KINDS = [
  { id: "mc", label: "MC" },
  { id: "sax", label: "Sax" },
  { id: "dance", label: "Dance" },
  { id: "other", label: "Other" },
] as const;
export type BarKind = (typeof BAR_KINDS)[number]["id"];

/**
 * Times are minutes after midnight at the start of the party's date, so 10pm is 1320 and 1am the
 * next morning is 1500. The night runs from noon to noon.
 */
export const NIGHT_STARTS = 12 * 60;
export const NIGHT_ENDS = 36 * 60;

export type LineupSlot = {
  id: string;
  startsAt: number;
  endsAt: number;
  /** What the slot is called now: the DJ's own title, or Abel's default. */
  vibe: string;
  defaultVibe: string;
  sound: string;
  bigMoment: boolean;
  /** False for the pre-made mix, which has no DJ and no edit link. */
  claimable: boolean;
  djName: string | null;
  /** The set, in playing order. */
  songIds: string[];
};

export type LineupBar = {
  id: string;
  kind: BarKind;
  label: string;
  startsAt: number;
  endsAt: number;
  note: string;
  optional: boolean;
};

export type LineupSong = {
  requests?: number;
  requestedBy?: string[];
  id: string;
  title: string;
  artist: string;
  link: string | null;
  group: SongGroup;
  /** A song Abel asked for. */
  favourite: boolean;
  /** Has to be played, so it stays with its slot when a DJ leaves or moves. */
  mustPlay: boolean;
  /** Heard in the pre-made mix. DJs can still take it for their own slot. */
  inMix: boolean;
};

export type LineupBoard = {
  publicClaims: boolean;
  locked: boolean;
  slots: LineupSlot[];
  bars: LineupBar[];
  songs: LineupSong[];
  viewer: {
    owner: boolean;
    slotId: string | null;
    /** This browser holds an edit key that no longer opens any slot. */
    linkExpired: boolean;
  };
};

export type SlotInput = {
  startsAt: number;
  endsAt: number;
  vibe: string;
  sound: string;
  bigMoment: boolean;
  claimable: boolean;
  djName: string;
};
export type BarInput = Omit<LineupBar, "id">;
export type SongInput = { title: string; artist: string; link: string };

export type OwnerSongInput = SongInput & {
  group: SongGroup;
  favourite: boolean;
  mustPlay: boolean;
  inMix: boolean;
};

export type SlotEdit = {
  type: "edit-detail";
  slotId: string;
  field: "djName" | "vibe" | "sound";
  before: string;
  value: string;
};

export type LineupAction =
  | SlotEdit
  /** `fromSlotId` moves the song out of that slot. Without it the song is added. */
  | {
      type: "place-song";
      songId: string;
      slotId: string;
      index: number | null;
      fromSlotId?: string | null;
    }
  | { type: "return-song"; songId: string; slotId: string }
  /** Songs a DJ typed or pasted. Ones the bank already has are used from there. */
  | { type: "add-songs"; slotId: string; songs: SongInput[] }
  | { type: "save-set"; slotId: string; djName: string; vibe: string }
  | { type: "release-slot"; slotId: string }
  // Owner only from here.
  | {
      type: "save-slot";
      initial?: Pick<LineupSlot, "djName" | "vibe" | "sound">;
      slotId: string | null;
      slot: SlotInput;
    }
  | { type: "delete-slot"; slotId: string }
  | {
      type: "move-claim";
      fromSlotId: string;
      toSlotId: string;
      expectedNames?: [string | null, string | null];
    }
  | { type: "save-bar"; barId: string | null; bar: BarInput }
  | { type: "delete-bar"; barId: string }
  | {
      type: "save-song";
      songId: string | null;
      song: OwnerSongInput;
    }
  | { type: "delete-song"; songId: string }
  | { type: "set-public-claims"; enabled: boolean }
  | { type: "set-locked"; locked: boolean };

export type LineupResult =
  | { ok: true; board: LineupBoard }
  | { ok: false; message: string; board: LineupBoard | null };
export type LineupLinkResult =
  | { ok: true; board: LineupBoard; token: string }
  | { ok: false; message: string; board: LineupBoard | null };

/** The songs a slot will play, in order. The pre-made mix plays the songs marked for it. */
export function songsInSlot(board: LineupBoard, slot: LineupSlot): LineupSong[] {
  if (!slot.claimable) return board.songs.filter((song) => song.inMix);
  return slot.songIds.flatMap((id) => board.songs.find((song) => song.id === id) ?? []);
}

/** Every slot that plays a song. More than one means it is planned twice in the night. */
export function slotsPlaying(board: LineupBoard, song: LineupSong): LineupSlot[] {
  return board.slots.filter((slot) =>
    slot.claimable ? slot.songIds.includes(song.id) : song.inMix,
  );
}

/** The running order after putting `id` at `index`; null means the end. */
export function placeInOrder(order: readonly string[], id: string, index: number | null) {
  const rest = order.filter((other) => other !== id);
  const at = index === null ? rest.length : Math.max(0, Math.min(index, rest.length));
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

/** The board as it will look once the server accepts a song being placed or taken out. */
export function withSongPlaced(
  board: LineupBoard,
  songId: string,
  to: { slotId: string; index: number | null } | null,
  fromSlotId: string | null,
): LineupBoard {
  return {
    ...board,
    slots: board.slots.map((slot) => {
      if (slot.id === to?.slotId) {
        return { ...slot, songIds: placeInOrder(slot.songIds, songId, to.index) };
      }
      if (slot.id !== fromSlotId) return slot;
      return { ...slot, songIds: slot.songIds.filter((id) => id !== songId) };
    }),
  };
}

function clock(minutes: number) {
  const hour = Math.floor(minutes / 60) % 24;
  return {
    time: `${hour % 12 || 12}:${String(minutes % 60).padStart(2, "0")}`,
    half: hour < 12 ? "am" : "pm",
  };
}

export function formatTime(minutes: number): string {
  const { time, half } = clock(minutes);
  return `${time}${half}`;
}

export function formatRange(startsAt: number, endsAt: number): string {
  const start = clock(startsAt);
  const end = clock(endsAt);
  return `${start.time}${start.half === end.half ? "" : start.half}–${end.time}${end.half}`;
}

/** For `<input type="time">`. */
export function toTimeInput(minutes: number): string {
  return `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** A time before noon belongs to the morning after. `isEnd` lets a bar run up to noon. */
export function fromTimeInput(value: string, isEnd = false): number | null {
  const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(value);
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  if (minutes >= 24 * 60) return null;
  return minutes < NIGHT_STARTS || (isEnd && minutes === NIGHT_STARTS) ? minutes + 1440 : minutes;
}

export type TimelineSegment = {
  bar: LineupBar;
  /** Where the bar sits inside this row, as percentages of the row's height. */
  top: number;
  height: number;
  starts: boolean;
  ends: boolean;
};
export type TimelineRow = {
  key: string;
  slot: LineupSlot | null;
  startsAt: number;
  endsAt: number;
  segments: TimelineSegment[];
};

/**
 * One row for each slot, and one for any stretch with nobody on the decks. Rows can grow to fit
 * their songs because each bar is cut at the row edges and drawn as a share of that row.
 */
export function buildTimeline(
  slots: readonly LineupSlot[],
  bars: readonly LineupBar[],
): TimelineRow[] {
  const ordered = [...slots].sort((a, b) => a.startsAt - b.startsAt || a.endsAt - b.endsAt);
  const edges = [...ordered, ...bars];
  if (edges.length === 0) return [];
  const finish = Math.max(...edges.map((edge) => edge.endsAt));
  let cursor = Math.min(...edges.map((edge) => edge.startsAt));

  const rows: Omit<TimelineRow, "segments">[] = [];
  const gapUntil = (until: number) => {
    if (until > cursor)
      rows.push({ key: `gap-${cursor}`, slot: null, startsAt: cursor, endsAt: until });
  };
  for (const slot of ordered) {
    gapUntil(slot.startsAt);
    rows.push({ key: slot.id, slot, startsAt: slot.startsAt, endsAt: slot.endsAt });
    cursor = Math.max(cursor, slot.endsAt);
  }
  gapUntil(finish);

  return rows.map((row) => ({
    ...row,
    segments: bars.flatMap((bar) => {
      const from = Math.max(bar.startsAt, row.startsAt);
      const to = Math.min(bar.endsAt, row.endsAt);
      if (to <= from) return [];
      const length = row.endsAt - row.startsAt;
      return [
        {
          bar,
          top: ((from - row.startsAt) / length) * 100,
          height: ((to - from) / length) * 100,
          starts: from === bar.startsAt,
          ends: to === bar.endsAt,
        },
      ];
    }),
  }));
}

/** Anyone can post a link to this page, so only well-known music sites are accepted. */
const MUSIC_HOSTS = [
  "spotify.com",
  "spotify.link",
  "apple.com",
  "youtube.com",
  "youtu.be",
  "soundcloud.com",
  "deezer.com",
  "tidal.com",
  "audiomack.com",
  "bandcamp.com",
  "boomplay.com",
  "beatport.com",
];

/** Returns a clean https music link, null when blank, or undefined when it is not allowed. */
export function parseMusicLink(value: string): string | null | undefined {
  const text = value.trim();
  if (!text) return null;
  if (text.length > LINEUP_LIMITS.link) return undefined;
  const url = URL.parse(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  if (!url || url.username || url.password || url.port) return undefined;
  const host = url.hostname.toLowerCase();
  if (!MUSIC_HOSTS.some((known) => host === known || host.endsWith(`.${known}`))) return undefined;
  url.protocol = "https:";
  return url.href.length <= LINEUP_LIMITS.link ? url.href : undefined;
}

/** A line from a pasted list: "Title - Artist", "Title by Artist" or just a title, link optional. */
function readSongLine(line: string): SongInput {
  const address = /https?:\/\/\S+/i.exec(line)?.[0] ?? "";
  const words = line
    .replace(address, "")
    // Numbering, bullets and track lengths come along when a playlist is copied.
    .replace(/^\s*(?:\d{1,3}[.)]\s+|[-•*]\s+)/, "")
    .replace(/\s+\(?\d{1,2}:\d{2}\)?\s*$/, "")
    .trim();
  const [, title, artist] =
    /^(.+?)(?:\s+[-–—]\s+|\t+)(.+)$/.exec(words) ?? /^(.+)\s+by\s+(.+)$/i.exec(words) ?? [];
  return {
    title: (title ?? words).trim().slice(0, LINEUP_LIMITS.title),
    artist: (artist ?? "").trim().slice(0, LINEUP_LIMITS.artist),
    link: parseMusicLink(address) ?? "",
  };
}

/** One song for each line. A line that is only a link has no title, so the page can point it out. */
export function readSongLines(text: string): SongInput[] {
  const seen = new Set<string>();
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map(readSongLine)
    .filter((song) => {
      const key = `${fold(song.title)}|${fold(song.artist)}|${song.title ? "" : song.link}`;
      return !seen.has(key) && seen.add(key);
    });
}

const fold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim() || value.trim().toLowerCase();

/** Finds a typed song in the bank, whichever way round title and artist were written. */
export function findInBank<T extends { title: string; artist: string }>(
  songs: readonly T[],
  { title, artist }: { title: string; artist: string },
): T | undefined {
  const named = (name: string) =>
    songs.filter(
      (song) =>
        fold(name) &&
        [song.title, song.title.replace(/\(.*?\)/g, "")].some(
          (known) => fold(known) === fold(name),
        ),
    );
  const by = (song: T, name: string) => {
    const [known, given] = [` ${fold(song.artist)} `, ` ${fold(name)} `];
    return known.includes(given) || given.includes(known);
  };
  const exact = named(title).find((song) => fold(song.artist) === fold(artist));
  if (exact) return exact;
  if (!artist) {
    const matches = named(title);
    return matches.length === 1 ? matches[0] : undefined;
  }
  return (
    named(title).find((song) => by(song, artist)) ?? named(artist).find((song) => by(song, title))
  );
}
