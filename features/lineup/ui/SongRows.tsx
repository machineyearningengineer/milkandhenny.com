import { Fragment, useMemo, useState } from "react";

import {
  SONG_GROUPS,
  formatTime,
  slotsPlaying,
  songsInSlot,
  type LineupBoard,
  type LineupSlot,
  type LineupSong,
  type SongGroup,
} from "../types";

/** `from` is the set a song is picked up from, or null for the song bank. */
export type SongControls = {
  onGrab: (event: React.PointerEvent<HTMLElement>, songId: string, from: string | null) => void;
  onHandleKey: (
    event: React.KeyboardEvent<HTMLElement>,
    songId: string,
    from: string | null,
  ) => void;
  onHandleBlur: () => void;
  held: { songId: string; from: string | null } | null;
};

const place = (slot: LineupSlot) => {
  const time = formatTime(slot.startsAt);
  if (slot.claimable && !slot.djName) return `the open ${time} slot`;
  return `${slot.djName ?? slot.vibe} at ${time}`;
};
export const placeNames = (slots: readonly LineupSlot[]) => slots.map(place).join(", ");

function DragHandle({
  song,
  from,
  controls,
  onTap,
}: {
  song: LineupSong;
  from: string | null;
  controls: SongControls;
  onTap: () => void;
}) {
  return (
    <button
      type="button"
      data-drag-handle
      aria-label={`Move ${song.title}`}
      aria-describedby="lineup-drag-help"
      aria-pressed={controls.held?.songId === song.id && controls.held.from === from}
      onClick={onTap}
      onKeyDown={(event) => controls.onHandleKey(event, song.id, from)}
      onBlur={controls.onHandleBlur}
      className="lineup-handle relative z-10 grid h-11 w-8 shrink-0 place-items-center rounded font-mono text-lg leading-none theme-muted"
    >
      <span aria-hidden>⠿</span>
    </button>
  );
}

function SongName({
  song,
  note,
  playing,
  clash,
}: {
  song: LineupSong;
  note?: string;
  /** Who else has it, in words. */
  playing: string;
  clash: boolean;
}) {
  return (
    <div className="min-w-0 flex-1 py-1 [overflow-wrap:anywhere]">
      <p className="font-serif text-base font-semibold leading-tight">
        {song.title}{" "}
        {(song.mustPlay || song.favourite) && (
          <span className="lineup-star whitespace-nowrap font-mono text-[0.6875rem] font-bold">
            {song.mustPlay ? "★ must play" : "♥ Abel’s pick"}
          </span>
        )}
      </p>
      <p className="font-serif text-sm leading-snug theme-muted">
        {song.artist}
        {note && ` · ${note}`}
        {song.link && (
          <>
            {" · "}
            <a
              href={song.link}
              target="_blank"
              rel="noopener noreferrer nofollow ugc"
              aria-label={`Listen to ${song.title}`}
              className="relative z-10 inline-block py-1 underline underline-offset-2"
            >
              listen
            </a>
          </>
        )}
      </p>
      {playing && (
        <p className={`font-mono text-xs leading-snug ${clash ? "lineup-clash" : "theme-muted"}`}>
          {clash && "⚠ "}
          {playing}
        </p>
      )}
    </div>
  );
}

const Insert = () => <li aria-hidden className="lineup-insert" />;

/** A slot's songs in playing order. Without controls it is a plain numbered list. */
export function SetList({
  board,
  slot,
  controls,
  insertAt,
  onPickUp,
  onPutDown,
  onRemove,
}: {
  board: LineupBoard;
  slot: LineupSlot;
  controls: SongControls | null;
  /** Where the song in hand would land, counted without that song. */
  insertAt: { songId: string; index: number | null } | null;
  onPickUp: (songId: string) => void;
  /** Present while a tapped song waits for its place: the next song tapped is where it goes. */
  onPutDown: ((index: number) => void) | null;
  onRemove: (songId: string) => void;
}) {
  const songs = songsInSlot(board, slot);
  const others = songs.filter((song) => song.id !== insertAt?.songId);
  const before = insertAt ? others[insertAt.index ?? others.length]?.id : undefined;
  return (
    <ol aria-label={`Songs at ${formatTime(slot.startsAt)}`}>
      {songs.map((song, index) => {
        const also = slotsPlaying(board, song).filter((other) => other.id !== slot.id);
        return (
          <Fragment key={song.id}>
            {insertAt && before === song.id && <Insert />}
            <li
              data-set-song={song.id}
              data-clash={also.length > 0 ? "" : undefined}
              onPointerDown={
                controls ? (event) => controls.onGrab(event, song.id, slot.id) : undefined
              }
              onClickCapture={
                onPutDown
                  ? (event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onPutDown(index);
                    }
                  : undefined
              }
              className={`lineup-cell flex items-center gap-x-1 py-0.5 lg:px-2 ${
                insertAt?.songId === song.id ? "opacity-40" : ""
              }`}
            >
              {controls ? (
                <DragHandle
                  song={song}
                  from={slot.id}
                  controls={controls}
                  onTap={() => onPickUp(song.id)}
                />
              ) : (
                <span aria-hidden className="w-7 shrink-0 font-mono text-xs theme-muted">
                  {index + 1}
                </span>
              )}
              <SongName
                song={song}
                playing={also.length > 0 ? `Also: ${placeNames(also)}` : ""}
                clash
              />
              {controls && (
                <button
                  type="button"
                  aria-label={`Remove ${song.title}`}
                  onClick={() => onRemove(song.id)}
                  className="grid h-11 w-8 shrink-0 place-items-center font-mono text-base theme-muted"
                >
                  ×
                </button>
              )}
            </li>
          </Fragment>
        );
      })}
      {insertAt && !before && <Insert />}
      {songs.length === 0 && (
        <li className="py-3 font-serif text-sm theme-muted lg:px-3">No songs yet.</li>
      )}
    </ol>
  );
}

type ListProps = {
  board: LineupBoard;
  /** The slot that a tap fills: the DJ's own, or the one Abel picked. */
  target: LineupSlot | null;
  controls: SongControls | null;
  onToggle: (songId: string) => void;
  onEdit: ((song: LineupSong) => void) | null;
  /** Adds a song the bank does not have, starting from what was searched for. */
  onNew: ((title: string) => void) | null;
};

/** One song in the bank. The whole row adds it to the set, or takes it back out. */
function ListSong({
  board,
  song,
  target,
  controls,
  onToggle,
  onEdit,
  showGenre,
}: Omit<ListProps, "onNew"> & { song: LineupSong; showGenre: boolean }) {
  const playing = slotsPlaying(board, song);
  const added = target?.songIds.includes(song.id) ?? false;
  const others = playing.filter((slot) => !added || slot.id !== target?.id);
  const clash = playing.length > 1;
  const genre = showGenre ? SONG_GROUPS.find((group) => group.id === song.group)?.label : undefined;
  return (
    <li
      data-list-song={song.id}
      data-clash={clash ? "" : undefined}
      onPointerDown={controls ? (event) => controls.onGrab(event, song.id, null) : undefined}
      className="lineup-cell relative flex items-center gap-x-1 py-0.5 lg:px-2"
    >
      {controls && (
        <DragHandle song={song} from={null} controls={controls} onTap={() => onToggle(song.id)} />
      )}
      <SongName
        song={song}
        note={genre}
        playing={others.length > 0 ? `${added ? "Also: " : ""}${placeNames(others)}` : ""}
        clash={clash}
      />
      {onEdit && (
        <button
          type="button"
          onClick={() => onEdit(song)}
          aria-label={`Edit ${song.title}`}
          className="relative z-10 min-h-11 px-2 font-mono text-xs underline underline-offset-2"
        >
          edit
        </button>
      )}
      {target && (
        <button
          type="button"
          onClick={() => onToggle(song.id)}
          aria-label={
            onEdit
              ? `${added ? "Remove" : "Add"} ${song.title} ${added ? "from" : "to"} ${formatTime(target.startsAt)}`
              : `${added ? "Remove" : "Add"} ${song.title} ${added ? "from" : "to"} my slot`
          }
          className="lineup-pick"
          data-added={added ? "" : undefined}
        >
          <span aria-hidden>{added ? "✓" : "+"}</span>
        </button>
      )}
    </li>
  );
}

function NewSong({ title, onNew }: { title: string; onNew: (title: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onNew(title)}
      className="min-h-14 w-full text-left font-serif text-base underline underline-offset-4 lg:px-3"
    >
      {title ? `Add “${title}” yourself` : "Not here? Add your own song"}
    </button>
  );
}

const rank = (song: LineupSong) => (song.mustPlay ? 0 : song.favourite ? 1 : 2);

/** The whole song bank as one list. Any DJ can take any song, so genre is only a detail here. */
export function SongBank({ onNew, ...row }: ListProps) {
  const { songs } = row.board;
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase();
  const ordered = useMemo(
    () => [...songs].sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title, "en")),
    [songs],
  );
  const found = ordered.filter((song) => {
    const group = SONG_GROUPS.find((candidate) => candidate.id === song.group)?.label ?? "";
    return `${song.title} ${song.artist} ${group}`.toLocaleLowerCase().includes(query);
  });
  return (
    <section aria-labelledby="lineup-songs" id="songs" data-drop-list>
      <div className="flex items-baseline justify-between border-b border-[var(--shokoto-ink)] py-2 lg:px-2">
        <h2 id="lineup-songs" className="font-mono text-sm font-bold">
          song bank
        </h2>
        <p className="font-mono text-xs theme-muted">
          {row.target ? "tap to add" : `${songs.length} songs`}
        </p>
      </div>
      <div className="py-2 lg:px-2">
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search song, artist or genre"
          aria-label="Search song, artist or genre"
          className="font-serif"
        />
      </div>
      <ul>
        {found.map((song) => (
          <ListSong key={song.id} song={song} showGenre {...row} />
        ))}
      </ul>
      {found.length === 0 && (
        <p className="py-4 font-serif theme-muted lg:px-3">Nothing matches “{search.trim()}”.</p>
      )}
      {onNew && <NewSong title={found.length === 0 ? search.trim() : ""} onNew={onNew} />}
    </section>
  );
}

/** The same songs split by genre, each with the time and DJs that have it. */
export function GenreColumns({ onNew, ...row }: ListProps) {
  const [closed, setClosed] = useState<Partial<Record<SongGroup, boolean>>>({});
  const groups = SONG_GROUPS.map((group) => ({
    ...group,
    songs: row.board.songs.filter((song) => song.group === group.id),
  })).filter((group) => group.id !== "added" || group.songs.length > 0);
  return (
    <section aria-label="Songs by genre" id="songs" data-drop-list>
      <div className="lineup-genres">
        {groups.map((group) => (
          <div
            key={group.id}
            className="lineup-genre"
            data-closed={closed[group.id] ? "" : undefined}
          >
            <h2 className="border-b border-[var(--stone-300)]">
              <button
                type="button"
                aria-expanded={!closed[group.id]}
                onClick={() =>
                  setClosed((current) => ({ ...current, [group.id]: !current[group.id] }))
                }
                className={`flex min-h-12 w-full items-center justify-between gap-2 py-2 text-left font-mono text-sm font-bold lg:px-3 ${
                  closed[group.id]
                    ? "lg:[text-orientation:sideways] lg:[writing-mode:vertical-rl]"
                    : ""
                }`}
              >
                {group.label}
                <span className="shrink-0 whitespace-nowrap font-normal theme-muted">
                  {group.songs.length} {closed[group.id] ? "+" : "−"}
                </span>
              </button>
            </h2>
            {!closed[group.id] &&
              (group.songs.length > 0 ? (
                <ul>
                  {group.songs.map((song) => (
                    <ListSong key={song.id} song={song} showGenre={false} {...row} />
                  ))}
                </ul>
              ) : (
                <p className="py-4 font-serif text-sm theme-muted lg:px-3">
                  Nothing here yet. This one needs songs.
                </p>
              ))}
          </div>
        ))}
      </div>
      {onNew && <NewSong title="" onNew={onNew} />}
    </section>
  );
}
