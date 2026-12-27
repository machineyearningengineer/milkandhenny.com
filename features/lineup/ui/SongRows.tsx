import { Fragment, useMemo, useState } from "react";

import {
  SONG_GROUPS,
  findInBank,
  formatTime,
  readSongLines,
  slotsPlaying,
  songsInSlot,
  type LineupBoard,
  type LineupSlot,
  type LineupSong,
  type SongGroup,
  type SongInput,
} from "../types";
import { LineupIcon } from "./LineupIcon";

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
  genre,
  playing,
  clash,
}: {
  song: LineupSong;
  genre?: string;
  /** Who else has it, in words. */
  playing: string;
  clash: boolean;
}) {
  const mark = song.mustPlay ? "Must play" : song.favourite ? "Abel’s pick" : "";
  return (
    <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
      <p className="font-serif text-base font-semibold leading-tight">
        {song.title}
        {song.requests ? (
          <span
            className="ml-2 inline-flex items-center gap-1 whitespace-nowrap font-mono text-xs font-medium"
            title="Guest votes"
          >
            <span aria-hidden="true">♥</span>
            {song.requests}
            <span className="sr-only">{song.requests === 1 ? " guest vote" : " guest votes"}</span>
          </span>
        ) : null}
      </p>
      <p className="mt-0.5 font-serif text-sm leading-snug theme-muted">
        {[song.artist, genre].filter(Boolean).join(" · ")}
      </p>
      {song.requestedBy?.length ? (
        <details className="relative z-10 w-fit max-w-full">
          <summary className="cursor-pointer font-mono text-xs">Requested by</summary>
          <p className="lineup-note">{song.requestedBy.join(", ")}</p>
        </details>
      ) : null}
      {mark && <p className="lineup-mark">{mark}</p>}
      {playing && <p className={clash ? "lineup-clash" : "lineup-note"}>{playing}</p>}
    </div>
  );
}

function Listen({ song }: { song: LineupSong }) {
  if (!song.link) return null;
  return (
    <a
      href={song.link}
      target="_blank"
      rel="noopener noreferrer nofollow ugc"
      aria-label={`Listen to ${song.title}`}
      title="Listen"
      className="lineup-icon relative z-10 theme-muted"
    >
      <LineupIcon name="listen" />
    </a>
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
              className={`lineup-cell lineup-song ${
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
                playing={also.length > 0 ? `Also ${placeNames(also)}` : ""}
                clash
              />
              <div className="lineup-song-actions">
                {controls && (
                  <button
                    type="button"
                    aria-label={`Remove ${song.title}`}
                    title="Take out of this set"
                    onClick={() => onRemove(song.id)}
                    className="lineup-icon theme-muted"
                  >
                    <LineupIcon name="remove" />
                  </button>
                )}
                <Listen song={song} />
              </div>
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
  /** Adds typed or pasted songs to the target. Resolves to whether they were saved. */
  onAddSongs: ((songs: SongInput[]) => Promise<boolean>) | null;
  /** Abel's full form for a new bank song. */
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
}: Omit<ListProps, "onNew" | "onAddSongs"> & { song: LineupSong; showGenre: boolean }) {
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
      className="lineup-cell lineup-song"
    >
      {controls && (
        <DragHandle song={song} from={null} controls={controls} onTap={() => onToggle(song.id)} />
      )}
      <SongName
        song={song}
        genre={genre}
        playing={others.length > 0 ? `${added ? "Also " : ""}${placeNames(others)}` : ""}
        clash={clash}
      />
      <div className="lineup-song-actions">
        {target && (
          <button
            type="button"
            onClick={() => onToggle(song.id)}
            aria-label={`${added ? "Remove" : "Add"} ${song.title} ${added ? "from" : "to"} ${
              onEdit ? formatTime(target.startsAt) : "my slot"
            }`}
            title={added ? "Take out of the set" : "Add to the set"}
            className="lineup-icon lineup-pick"
            data-added={added ? "" : undefined}
          >
            <LineupIcon name={added ? "added" : "add"} />
          </button>
        )}
        <Listen song={song} />
        {onEdit && (
          <button
            type="button"
            onClick={() => onEdit(song)}
            aria-label={`Edit ${song.title}`}
            className="lineup-link relative z-10 px-1"
          >
            edit
          </button>
        )}
      </div>
    </li>
  );
}

const rank = (song: LineupSong) => (song.mustPlay ? 0 : song.favourite ? 1 : 2);

/**
 * The whole song bank under one box, which searches it and also takes songs it does not have. A
 * pasted list shows what each line will add before anything is saved.
 */
export function SongBank({ onAddSongs, onNew, ...row }: ListProps) {
  const { songs } = row.board;
  const [text, setText] = useState("");
  const [byVotes, setByVotes] = useState(false);
  const query = text.trim().toLocaleLowerCase();
  const ordered = useMemo(
    () =>
      [...songs].sort(
        (a, b) =>
          (byVotes ? 0 : rank(a) - rank(b)) ||
          (b.requests ?? 0) - (a.requests ?? 0) ||
          rank(a) - rank(b) ||
          a.title.localeCompare(b.title, "en"),
      ),
    [songs, byVotes],
  );
  const lines = readSongLines(text);
  const pasted = lines.length > 1;
  const found = pasted
    ? []
    : ordered.filter((song) => {
        const group = SONG_GROUPS.find((candidate) => candidate.id === song.group)?.label ?? "";
        return `${song.title} ${song.artist} ${group}`.toLocaleLowerCase().includes(query);
      });
  const ready = lines.filter((line) => line.title);
  // One line that names a song in the bank is a search. Its row is there to tap.
  const known = !pasted && ready[0] ? findInBank(songs, ready[0]) : undefined;
  const addAll = async () => {
    if (ready.length > 0 && (await onAddSongs?.(ready))) setText("");
  };
  return (
    <section aria-labelledby="lineup-songs" id="songs" data-drop-list>
      <div className="flex items-baseline justify-between border-b border-[var(--shokoto-ink)] py-2 lg:px-3">
        <h2 id="lineup-songs" className="font-mono text-sm font-bold">
          song bank
        </h2>
        <p className="font-mono text-xs theme-muted">
          {row.target ? "tap to add" : `${songs.length} songs`}
        </p>
      </div>
      {(byVotes || songs.some((song) => song.requests)) && (
        <button
          type="button"
          className="lineup-link my-1 lg:mx-3"
          aria-pressed={byVotes}
          onClick={() => setByVotes(!byVotes)}
        >
          <span aria-hidden="true">♥ </span>Most requested
          {byVotes && <span aria-hidden="true"> ✓</span>}
        </button>
      )}
      <div className="py-2 lg:px-3">
        <textarea
          rows={1}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (!known) void addAll();
            else if (row.target && !row.target.songIds.includes(known.id)) {
              row.onToggle(known.id);
              setText("");
            }
          }}
          placeholder={onAddSongs ? "Search, or paste your songs" : "Search song, artist or genre"}
          aria-label={onAddSongs ? "Search or paste songs, one per line" : "Search songs"}
          className="lineup-songbox font-serif"
        />
        {onAddSongs && query && !known && (
          <button
            type="button"
            disabled={ready.length === 0}
            onClick={() => void addAll()}
            className="mh-action mh-action--primary mt-2 min-h-12 w-full normal-case disabled:opacity-40"
          >
            {pasted ? `Add ${ready.length} songs` : `Add “${ready[0]?.title ?? ""}”`}
          </button>
        )}
      </div>
      {onAddSongs && ready.length < lines.length && (
        <p className="pb-2 font-serif text-sm lg:px-3">
          A link needs the song’s name beside it, such as “Gasolina - Daddy Yankee https://…”.
        </p>
      )}
      {pasted && (
        <ul aria-label="Songs to add" className="lineup-pasted">
          {ready.map((line) => {
            const match = findInBank(songs, line);
            const song = match ?? line;
            return (
              <li key={`${line.title}|${line.artist}`} className="lineup-cell lineup-song">
                <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <p className="font-serif text-base font-semibold leading-tight">{song.title}</p>
                  <p className="mt-0.5 font-serif text-sm theme-muted">{song.artist}</p>
                </div>
                <span className="font-mono text-xs theme-muted">{match ? "in bank" : "new"}</span>
              </li>
            );
          })}
        </ul>
      )}
      <ul>
        {found.map((song) => (
          <ListSong key={song.id} song={song} showGenre {...row} />
        ))}
      </ul>
      {!pasted && found.length === 0 && (
        <p className="py-4 font-serif theme-muted lg:px-3">Not in the bank yet.</p>
      )}
      {onNew && (
        <button
          type="button"
          onClick={() => onNew(text.trim())}
          className="min-h-14 w-full text-left font-serif text-base underline underline-offset-4 lg:px-3"
        >
          Add a song to the bank
        </button>
      )}
    </section>
  );
}

/** The same songs split by genre, each with the time and DJs that have it. */
export function GenreColumns(row: Omit<ListProps, "onNew" | "onAddSongs">) {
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
                <span className="flex shrink-0 items-center gap-1 font-normal theme-muted">
                  {group.songs.length}
                  <LineupIcon name={closed[group.id] ? "open" : "close"} />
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
    </section>
  );
}
