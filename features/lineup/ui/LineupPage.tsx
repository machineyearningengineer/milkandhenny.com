import { useEffect, useState, useSyncExternalStore } from "react";

import { useActionDialog } from "@/hooks/useActionDialog";

import {
  LINEUP_LIMITS,
  formatRange,
  formatTime,
  placeInOrder,
  slotsPlaying,
  songsInSlot,
  type LineupBar,
  type LineupSlot,
  type LineupSong,
  type SongInput,
} from "../types";
import { EditLinkSheet } from "./DjSheets";
import { SlotDetails } from "./SlotDetails";
import { LineupIcon } from "./LineupIcon";
import { LineupTimeline, barText } from "./LineupTimeline";
import { BarsSheet, SlotSheet, SongSheet } from "./OwnerSheets";
import { GenreColumns, SetList, SongBank, placeNames, type SongControls } from "./SongRows";
import { useLineup } from "./useLineup";
import { useSongDrag, type DropTarget } from "./useSongDrag";
import "./lineup.css";

type Sheet =
  | { kind: "slot"; slotId: string }
  | { kind: "new-slot" }
  | { kind: "bars"; bar?: LineupBar }
  | { kind: "new-song"; title: string }
  | { kind: "song"; songId: string }
  | { kind: "link"; title: string; link: string; explanation: string };

/** A song picked up with a key or a tap. Nothing is saved until it is put down. */
type Lift = {
  songId: string;
  from: string | null;
  slotId: string;
  index: number;
  tapped: boolean;
};

const WIDE = "(min-width: 64rem)";
const watchWidth = (onChange: () => void) => {
  const media = window.matchMedia(WIDE);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
};
/** Wide screens show slots as columns, where every set can be open at once. */
const useWide = () =>
  useSyncExternalStore(
    watchWidth,
    () => window.matchMedia(WIDE).matches,
    () => false,
  );

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

export function LineupPage() {
  const { confirm: askFirst, dialog: askDialog } = useActionDialog();
  const [claiming, setClaiming] = useState<string | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [moving, setMoving] = useState<LineupSlot | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [lift, setLift] = useState<Lift | null>(null);
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [chosenView, setView] = useState<"mine" | "time" | "genre" | null>(null);
  const wide = useWide();
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [spoken, setSpoken] = useState("");
  const [dragging, setDragging] = useState(false);
  const { board, saving, notice, edit, claim, myLink, issueLink } = useLineup(
    dragging || lift !== null || claiming !== null || moving !== null,
  );
  const { owner, slotId: mySlotId } = board.viewer;
  const slotById = (id: string | null) => board.slots.find((slot) => slot.id === id) ?? null;
  const songById = (id: string) => board.songs.find((song) => song.id === id);
  const target = owner ? (slotById(chosenId) ?? slotById(mySlotId)) : slotById(mySlotId);
  const targetId = target?.id;
  const mySlot = slotById(mySlotId);
  // A DJ starts on their own slot. The whole night is one tap away.
  const view = chosenView === "mine" || !chosenView ? (mySlot ? "mine" : "time") : chosenView;
  const mayChange = owner || !board.locked;
  const mayEditSlot = (slotId: string) =>
    mayChange && (owner ? slotById(slotId)?.claimable === true : slotId === mySlotId);
  const openCount = board.slots.filter((slot) => slot.claimable && !slot.djName).length;

  const place = (songId: string, slotId: string, index: number | null, from: string | null) => {
    const slot = slotById(slotId);
    const song = songById(songId);
    if (!slot || !song || placeInOrder(slot.songIds, songId, index).join() === slot.songIds.join())
      return;
    const others = slotsPlaying(board, song).filter(({ id }) => id !== slotId && id !== from);
    const adding = !slot.songIds.includes(songId);
    void edit(
      { type: "place-song", songId, slotId, index, fromSlotId: from },
      adding
        ? `Added to ${formatTime(slot.startsAt)}.${others.length ? ` Also ${placeNames(others)}.` : ""}`
        : undefined,
    );
  };
  const takeOut = (songId: string, slotId: string) =>
    void edit({ type: "return-song", songId, slotId });

  const moveDJ = async (from: LineupSlot, to: LineupSlot) => {
    if (!owner || !from.djName || !to.claimable || from.id === to.id) return;
    await edit(
      {
        type: "move-claim",
        fromSlotId: from.id,
        toSlotId: to.id,
        expectedNames: [from.djName, to.djName],
      },
      to.djName ? "Sets swapped." : "Set moved.",
    );
    setMoving(null);
  };
  const onDrop = (songId: string, from: string | null, over: DropTarget) => {
    if (songId.startsWith("dj:")) {
      const source = slotById(from),
        destination = slotById(over.slotId);
      if (source && destination) void moveDJ(source, destination);
      return;
    }
    if (over.slotId === null) {
      if (from) takeOut(songId, from);
    } else if (mayEditSlot(over.slotId)) {
      place(songId, over.slotId, over.index, from);
    }
  };
  const { drag, begin } = useSongDrag(onDrop);
  // A late slot starts off the side of a laptop screen, where no song could be dropped on it.
  useEffect(() => {
    if (!wide || !targetId || view !== "time") return;
    const column = document.querySelector(`[data-slot-id="${targetId}"]`);
    const scroller = column?.closest(".lineup-time");
    const edge = scroller?.querySelector(".lineup-time-head")?.getBoundingClientRect().right;
    if (!column || !scroller || edge === undefined) return;
    const box = column.getBoundingClientRect();
    const past = box.right - scroller.getBoundingClientRect().right;
    if (box.left < edge) scroller.scrollLeft += box.left - edge;
    else if (past > 0) scroller.scrollLeft += past;
  }, [targetId, view, wide]);
  if (dragging !== (drag !== null)) setDragging(drag !== null);

  const say = (next: Lift) => {
    const slot = slotById(next.slotId);
    const others = slot?.songIds.filter((id) => id !== next.songId).length ?? 0;
    setSpoken(
      `${songById(next.songId)?.title}: position ${next.index + 1} of ${others + 1} at ${formatTime(slot?.startsAt ?? 0)}.`,
    );
  };
  const putDown = (held: Lift, index: number) => {
    setLift(null);
    setSpoken("Put down.");
    place(held.songId, held.slotId, index, held.from);
  };
  const handleKey = (
    event: React.KeyboardEvent<HTMLElement>,
    songId: string,
    from: string | null,
  ) => {
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      if (event.repeat) return;
      if (lift) return putDown(lift, lift.index);
      const slot = from ? slotById(from) : target;
      if (!slot) return setSpoken("Choose a slot first.");
      const at = slot.songIds.indexOf(songId);
      const next = {
        songId,
        from,
        slotId: slot.id,
        index: at < 0 ? slot.songIds.length : at,
        tapped: false,
      };
      setOpened((current) => ({ ...current, [slot.id]: true }));
      setLift(next);
      say(next);
      return;
    }
    if (!lift) return;
    if (event.key === "Escape") {
      setLift(null);
      setSpoken("Cancelled.");
      return;
    }
    const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    const hop = owner ? { ArrowLeft: -1, ArrowRight: 1 }[event.key] : undefined;
    if (!step && !hop) return;
    event.preventDefault();
    let { slotId, index } = lift;
    if (hop) {
      const open = board.slots.filter((slot) => slot.claimable);
      const next = open[open.findIndex((slot) => slot.id === slotId) + hop];
      if (!next) return;
      slotId = next.id;
      index = Number.POSITIVE_INFINITY;
      setOpened((current) => ({ ...current, [slotId]: true }));
    }
    const last = slotById(slotId)?.songIds.filter((id) => id !== songId).length ?? 0;
    const moved = {
      ...lift,
      songId,
      slotId,
      index: Math.max(0, Math.min(index + (step ?? 0), last)),
    };
    setLift(moved);
    say(moved);
  };
  const controls: SongControls = {
    onGrab: begin,
    onHandleKey: handleKey,
    // Tapping where a song goes takes focus off its handle, so only a key press ends here.
    onHandleBlur: () => setLift((held) => (held?.tapped ? held : null)),
    held: lift,
  };
  const listControls = mayChange && (owner || target) ? controls : null;
  const draggedDJ = drag?.songId.startsWith("dj:") ? slotById(drag.from) : null;
  const over =
    (lift?.tapped ? null : lift) ??
    (!draggedDJ && drag?.over?.slotId ? { songId: drag.songId, ...drag.over } : null);

  const showLink = async (request: Promise<string | null>, title: string, explanation: string) => {
    const link = await request;
    if (link) setSheet({ kind: "link", title, link, explanation });
  };
  const jump = (selector: string) => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document
      .querySelector(selector)
      ?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  };
  const showSet = (slotId: string) => {
    setView(slotId === mySlotId ? "mine" : "time");
    // Wait for the time view to be on the page before scrolling to it.
    requestAnimationFrame(() => jump(`[data-slot-id="${slotId}"]`));
  };
  const close = () => setSheet(null);

  const isOpen = (slot: LineupSlot) =>
    opened[slot.id] ?? (wide || slot.id === mySlotId || slot.id === chosenId);

  const renderList = (slot: LineupSlot) => {
    const editable = mayEditSlot(slot.id);
    const dragOver = editable && over?.slotId === slot.id;
    return (
      <SetList
        board={board}
        slot={slot}
        controls={editable ? controls : null}
        insertAt={dragOver ? over : null}
        onPickUp={(songId) =>
          setLift({ songId, from: slot.id, slotId: slot.id, index: 0, tapped: true })
        }
        onPutDown={lift?.tapped && lift.slotId === slot.id ? (index) => putDown(lift, index) : null}
        onRemove={(songId) => takeOut(songId, slot.id)}
      />
    );
  };

  /** A DJ's own slot by itself: when, who is either side, and the songs. */
  const renderMySet = (slot: LineupSlot) => {
    const at = board.slots.findIndex((other) => other.id === slot.id);
    const name = (other: LineupSlot | undefined) =>
      other && (other.djName ?? (other.claimable ? "an open slot" : other.vibe));
    const [before, after] = [name(board.slots[at - 1]), name(board.slots[at + 1])];
    const around = [before && `After ${before}`, after && `before ${after}`].filter(Boolean);
    const bars = board.bars.filter(
      (bar) => bar.startsAt < slot.endsAt && bar.endsAt > slot.startsAt,
    );
    return (
      <section
        aria-label="My set"
        data-slot-id={slot.id}
        data-drop-slot={mayEditSlot(slot.id) ? slot.id : undefined}
        data-drop-active={over?.slotId === slot.id ? "" : undefined}
        className="lineup-mine"
      >
        <div className="relative flex flex-col items-stretch gap-2 border-b border-[var(--stone-300)] pb-4 lg:px-4 lg:pt-4">
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <p className="font-mono text-xl font-bold tracking-tight">
              {formatRange(slot.startsAt, slot.endsAt)}
            </p>
            {details(slot, bars)}
            <p className="mt-2 font-serif text-sm theme-muted">{around.join(", ")}</p>
          </div>
          <div className="shrink-0">{renderActions(slot)}</div>
        </div>
        {renderList(slot)}
      </section>
    );
  };

  const details = (slot: LineupSlot, cues: LineupBar[] = []) => (
    <SlotDetails
      key={slot.id}
      onHighlight={owner ? () => setSheet({ kind: "slot", slotId: slot.id }) : undefined}
      claiming={
        !board.publicClaims && !owner && !slot.djName && slot.claimable ? (
          "DJ to be announced"
        ) : board.publicClaims &&
          claiming === slot.id &&
          !slot.djName &&
          !board.locked &&
          !owner &&
          !mySlotId ? (
          <input
            name="djName"
            required
            aria-label="Your DJ name"
            placeholder="Your DJ name"
            ref={focusName}
            maxLength={LINEUP_LIMITS.name}
            form={"claim-" + slot.id}
            className="lineup-inline"
            enterKeyHint="done"
            onKeyDown={(event) => {
              if (event.key === "Escape") setClaiming(null);
            }}
          />
        ) : null
      }
      cues={cues.map((bar) =>
        owner ? (
          <button
            type="button"
            key={bar.id}
            className="lineup-detail"
            onClick={() => setSheet({ kind: "bars", bar })}
          >
            {barText(bar)}
          </button>
        ) : (
          <span key={bar.id}>{barText(bar)}</span>
        ),
      )}
      slot={slot}
      mine={slot.id === mySlotId}
      editable={mayChange && (owner || slot.id === mySlotId)}
      save={(change) => edit(change, "Saved.")}
    />
  );
  const renderSet = (slot: LineupSlot) => {
    const songs = songsInSlot(board, slot);
    const clashes = songs.filter((song) => slotsPlaying(board, song).length > 1).length;
    const editable = mayEditSlot(slot.id);
    const dragOver = editable && over?.slotId === slot.id;
    const open = isOpen(slot);
    const canAdd = owner && slot.claimable;
    if (!wide && !canAdd && songs.length === 0 && !open && !dragOver) return null;
    const selected = target?.id === slot.id;
    const empty = !wide && !songs.length && !open && !dragOver;
    const add =
      canAdd && (!wide || open) ? (
        <button
          type="button"
          aria-pressed={selected}
          aria-label={`${selected ? "Finish adding" : "Add songs"} at ${formatTime(slot.startsAt)}`}
          className="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded font-mono text-xs hover:bg-black/5"
          onClick={() => {
            setChosenId(selected ? null : slot.id);
            if (!selected) {
              setOpened((current) => ({ ...current, [slot.id]: true }));
              if (!wide) requestAnimationFrame(() => jump("#songs"));
            }
          }}
        >
          <LineupIcon name={selected ? "added" : "add"} />
        </button>
      ) : null;
    if (empty) return <div className="lineup-empty-add">{add}</div>;
    return (
      <>
        <div className="lineup-disclosure flex items-center rounded lg:rounded-none">
          <button
            type="button"
            aria-expanded={open}
            aria-label={`${open ? "Hide" : "Show"} ${plural(songs.length, "song")}${clashes ? `, ${clashes} shared,` : ""} at ${formatTime(slot.startsAt)}`}
            onClick={() => setOpened((current) => ({ ...current, [slot.id]: !open }))}
            className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 px-3 font-mono text-xs"
          >
            <span className={wide && !open ? "sr-only" : ""}>
              {open ? "Hide" : "Show"} {plural(songs.length, "song")}
              {clashes > 0 && <span className="lineup-clash">, {clashes} shared</span>}
            </span>
            <LineupIcon name={open ? "close" : "open"} />
          </button>
          {add}
        </div>
        {(open || dragOver) && renderList(slot)}
      </>
    );
  };

  const renderActions = (slot: LineupSlot) => {
    if (owner && view === "time" && moving && slot.claimable) {
      if (moving.id === slot.id)
        return (
          <button type="button" className="lineup-link" onClick={() => setMoving(null)}>
            cancel move
          </button>
        );
      return (
        <button
          type="button"
          disabled={saving}
          className="lineup-link"
          onClick={() => void moveDJ(moving, slot)}
        >
          {slot.djName ? "Swap with" : "Move here —"} {moving.djName}
        </button>
      );
    }
    if (owner) {
      const active = menu === slot.id;
      return (
        <>
          <button
            type="button"
            className="lineup-more"
            aria-expanded={active}
            aria-label={`Options at ${formatTime(slot.startsAt)}`}
            onClick={() => setMenu(active ? null : slot.id)}
          >
            <svg width="20" height="6" viewBox="0 0 20 6" fill="currentColor" aria-hidden>
              <circle cx="3" cy="3" r="1.7" />
              <circle cx="10" cy="3" r="1.7" />
              <circle cx="17" cy="3" r="1.7" />
            </svg>
          </button>
          {active && (
            <div className="flex flex-wrap items-center gap-4">
              {slot.djName && view === "time" && (
                <button
                  type="button"
                  className="lineup-link"
                  aria-label={"Move " + slot.djName}
                  onClick={() => {
                    setMenu(null);
                    setMoving(slot);
                  }}
                >
                  Move set
                </button>
              )}
              <button
                type="button"
                className="lineup-link"
                onClick={() => {
                  setMenu(null);
                  setSheet({ kind: "slot", slotId: slot.id });
                }}
              >
                Slot settings
              </button>
            </div>
          )}
        </>
      );
    }
    if (board.locked) return null;
    if (slot.id === mySlotId)
      return (
        <details className="font-mono text-xs">
          <summary className="lineup-link cursor-pointer">set options</summary>
          <button
            type="button"
            className="lineup-link block"
            onClick={() =>
              void showLink(
                myLink(),
                "Your edit link",
                "Use this private link to edit your set on another device.",
              )
            }
          >
            edit on another device
          </button>
          <button
            type="button"
            className="lineup-link block"
            disabled={saving}
            onClick={async () => {
              if (
                await askFirst({
                  title: "Give up this slot?",
                  description: "Your set comes off, and someone else can take the time.",
                  confirmLabel: "give it up",
                  intent: "danger",
                })
              )
                void edit({ type: "release-slot", slotId: slot.id }, "The slot is open again.");
            }}
          >
            give up this slot
          </button>
        </details>
      );
    if (!board.publicClaims || slot.djName || mySlotId || !slot.claimable) return null;
    if (claiming === slot.id)
      return (
        <form
          id={"claim-" + slot.id}
          className="flex w-full flex-wrap items-center gap-2"
          onSubmit={async (event) => {
            event.preventDefault();
            const name = String(new FormData(event.currentTarget).get("djName") ?? "").trim();
            if (!name || saving) return;
            const link = await claim(slot.id, name, "");
            setClaiming(null);
            if (link)
              setSheet({
                kind: "link",
                title: "It’s yours",
                link,
                explanation:
                  "This browser can now edit your slot. Keep this private link to edit from anywhere else.",
              });
          }}
        >
          <button type="submit" className="lineup-link" disabled={saving}>
            claim this slot
          </button>
          <button
            type="button"
            className="lineup-link"
            disabled={saving}
            onClick={() => setClaiming(null)}
          >
            cancel
          </button>
        </form>
      );
    return (
      <button
        type="button"
        onClick={() => setClaiming(slot.id)}
        aria-label={`Claim ${formatTime(slot.startsAt)}`}
        className="lineup-link lineup-tap"
      >
        claim this slot
      </button>
    );
  };

  const dragged = draggedDJ?.djName ?? (drag ? songById(drag.songId)?.title : undefined);
  const list = {
    board,
    target: mayChange ? target : null,
    controls: listControls,
    onToggle: (songId: string) => {
      if (!target) return;
      if (target.songIds.includes(songId)) takeOut(songId, target.id);
      else place(songId, target.id, null, null);
    },
    onAddSongs:
      mayChange && target
        ? (songs: SongInput[]) =>
            edit(
              { type: "add-songs", slotId: target.id, songs },
              `Added ${songs.length === 1 ? songs[0].title : plural(songs.length, "song")} to ${formatTime(target.startsAt)}.`,
            )
        : null,
    onNew: owner ? (title: string) => setSheet({ kind: "new-song", title }) : null,
    onEdit: owner ? (song: LineupSong) => setSheet({ kind: "song", songId: song.id }) : null,
  };
  const intro = owner
    ? "Tap text to edit. Hold and drag a set to move it, or use the three dots."
    : board.locked
      ? "The line-up is locked. Here’s the night."
      : mySlotId
        ? "Tap songs to add them, or paste your own list."
        : !board.publicClaims
          ? "Two 30-minute sets each. Feel out the room, then come back and lock in. Each set has a focus. The songs are inspiration. Blend genres and bring your own tunes. B2Bs welcome. I’ll sort timings and pairings once everyone’s in."
          : openCount > 0
            ? "DJs: tap an open time to claim it, then play what you want."
            : "Every slot is taken. Here’s the night.";
  return (
    <main id="main" className="lineup min-h-dvh">
      <div className={`px-5 pt-6 lg:px-8 ${target ? "pb-32" : "pb-16"}`}>
        <header className="lg:flex lg:items-end lg:justify-between lg:gap-8">
          <div>
            <h1 className="font-serif text-4xl font-semibold italic tracking-tight sm:text-5xl">
              Shiny Shokoto
            </h1>
            <p className="mt-1.5 font-mono text-sm">Friday 22 January 2027, 10pm–3am</p>
          </div>
          <p className="mt-3 max-w-md text-balance font-serif text-lg leading-snug lg:mt-0 lg:text-right">
            {intro}
          </p>
        </header>
        {board.viewer.linkExpired && !owner && (
          <p className="mt-3 font-serif text-[var(--shokoto-alert)]">
            Your slot was changed, so this browser can’t edit it any more. Ask Abel for a new link.
          </p>
        )}

        <div className="mt-5 flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Organise by" className="flex">
            {([...(mySlot ? (["mine"] as const) : []), "time", "genre"] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={view === option}
                onClick={() => {
                  setLift(null);
                  setMenu(null);
                  setMoving(null);
                  setClaiming(null);
                  setView(option);
                }}
                className="mh-action mh-action--secondary -ml-px first:ml-0 aria-pressed:bg-[var(--shokoto-gold)]"
              >
                {option === "mine" ? "my set" : `by ${option}`}
              </button>
            ))}
          </div>
          {view === "time" && !target && (
            <button type="button" onClick={() => jump("#songs")} className="mh-action lg:hidden">
              song bank
            </button>
          )}
          {owner && (
            <>
              <button
                type="button"
                onClick={() => setSheet({ kind: "new-slot" })}
                className="mh-action"
              >
                add slot
              </button>
              <button
                type="button"
                onClick={() => setSheet({ kind: "bars" })}
                className="mh-action"
              >
                timed cues
              </button>
              <button
                type="button"
                aria-pressed={board.publicClaims}
                disabled={saving || board.locked}
                onClick={() =>
                  void edit(
                    { type: "set-public-claims", enabled: !board.publicClaims },
                    board.publicClaims ? "Only you can assign sets." : "DJs can claim open sets.",
                  )
                }
                className="mh-action"
              >
                {board.publicClaims ? "stop public slot claims" : "allow public slot claims"}
              </button>
              <button
                type="button"
                aria-pressed={board.locked}
                disabled={saving}
                onClick={() =>
                  void edit(
                    { type: "set-locked", locked: !board.locked },
                    board.locked
                      ? "DJs can edit and guests can request songs again."
                      : "Locked. Guest requests are closed. Only you can edit now.",
                  )
                }
                className="mh-action"
              >
                {board.locked ? "unlock and reopen requests" : "lock line-up and close requests"}
              </button>
            </>
          )}
        </div>

        <p id="lineup-drag-help" className="sr-only">
          Drag to move. Or tap to pick up, then tap where it goes. With a keyboard, press space to
          pick up, use the arrow keys, then press space to put down.
        </p>
        <div className="mt-4">
          {view === "genre" ? (
            <GenreColumns
              board={board}
              target={list.target}
              controls={list.controls}
              onToggle={list.onToggle}
              onEdit={list.onEdit}
            />
          ) : (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-12 lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start lg:gap-6">
              {view === "mine" && mySlot ? (
                renderMySet(mySlot)
              ) : (
                <LineupTimeline
                  board={board}
                  dropSlotId={
                    draggedDJ
                      ? (drag?.over?.slotId ?? null)
                      : over?.slotId && mayEditSlot(over.slotId)
                        ? over.slotId
                        : null
                  }
                  mayDropOn={mayEditSlot}
                  isOpen={isOpen}
                  onDragSet={
                    owner && !moving
                      ? (event, slot) => begin(event, "dj:" + slot.id, slot.id)
                      : undefined
                  }
                  renderDetails={details}
                  renderSet={renderSet}
                  renderActions={renderActions}
                />
              )}
              <div className="lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto lg:border lg:border-[var(--stone-300)]">
                <SongBank {...list} />
              </div>
            </div>
          )}
        </div>
      </div>

      {target && mayChange && (
        <div
          data-drop-slot={target.id}
          data-drop-active={over?.slotId === target.id ? "" : undefined}
          className={`lineup-tray fixed inset-x-0 bottom-0 z-30 border-t border-[var(--stone-300)] bg-[var(--shokoto-milk-deep)] px-5 pt-2.5 ${
            view === "genre" ? "lg:px-8" : "lg:hidden"
          }`}
        >
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => showSet(target.id)}
              className="min-h-11 min-w-0 flex-1 text-left font-mono text-xs"
            >
              <strong className="block truncate font-serif text-base">
                {formatTime(target.startsAt)} {target.vibe}
              </strong>
              {drag && !draggedDJ ? (
                "drop here to add"
              ) : (
                <>
                  {plural(target.songIds.length, "song")},{" "}
                  <span className="underline underline-offset-2">see set</span>
                </>
              )}
            </button>
            {view !== "genre" && (
              <button
                type="button"
                onClick={() => jump("#songs")}
                className="mh-action mh-action--primary shrink-0"
              >
                add songs
              </button>
            )}
          </div>
        </div>
      )}

      <div
        role="status"
        className={`pointer-events-none fixed inset-x-0 z-[90] flex justify-center px-5 ${target ? "bottom-24 lg:bottom-6" : "bottom-6"}`}
      >
        {lift?.tapped && (
          <p className="rounded-lg bg-[var(--shokoto-gold)] px-4 py-3 font-serif">
            Tap where “{songById(lift.songId)?.title}” goes.
          </p>
        )}
        {notice && !lift?.tapped && (
          <p
            className={`rounded-lg px-4 py-3 font-serif text-[var(--shokoto-milk)] ${
              notice.tone === "bad" ? "bg-[var(--shokoto-alert)]" : "bg-[var(--shokoto-ink)]"
            }`}
          >
            {notice.text}
            {notice.undo && (
              <button
                type="button"
                className="pointer-events-auto ml-4 font-mono text-xs underline"
                onClick={() =>
                  notice.undo &&
                  void edit(notice.undo, notice.text === "Undone." ? "Saved." : "Undone.")
                }
              >
                {notice.text === "Undone." ? "Redo" : "Undo"}
              </button>
            )}
          </p>
        )}
      </div>
      <p aria-live="assertive" className="sr-only">
        {spoken}
      </p>
      {drag && dragged && (
        <p
          aria-hidden
          className="lineup-ghost lineup-gold truncate rounded-lg px-4 py-3 font-serif font-semibold"
          style={{ left: drag.x + 12, top: drag.y - 22 }}
        >
          {dragged}
        </p>
      )}
      {renderSheet()}
      {askDialog}
    </main>
  );

  function renderSheet() {
    if (!sheet) return null;
    if (sheet.kind === "link") {
      return (
        <EditLinkSheet
          key={sheet.link}
          title={sheet.title}
          link={sheet.link}
          explanation={sheet.explanation}
          onClose={close}
        />
      );
    }
    const common = { board, saving, edit, onClose: close };
    if (sheet.kind === "bars") return <BarsSheet {...common} initial={sheet.bar} />;
    if (sheet.kind === "new-song") {
      return <SongSheet {...common} song={null} title={sheet.title} />;
    }
    if (sheet.kind === "song") {
      const song = songById(sheet.songId);
      return song ? <SongSheet {...common} song={song} title="" /> : null;
    }
    const slot = "slotId" in sheet ? slotById(sheet.slotId) : null;
    if (sheet.kind === "new-slot" || sheet.kind === "slot") {
      if (sheet.kind === "slot" && !slot) return null;
      return (
        <SlotSheet
          {...common}
          slot={slot}
          onIssueLink={(claimed) =>
            void showLink(
              issueLink(claimed.id),
              `Edit link for ${claimed.djName}`,
              "Send this to them privately. Any earlier link for this slot has stopped working.",
            )
          }
        />
      );
    }
    return null;
  }
}

function focusName(input: HTMLInputElement | null) {
  input?.focus();
}
