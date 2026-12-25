import { useEffect, useState, useSyncExternalStore } from "react";

import {
  formatTime,
  placeInOrder,
  slotsPlaying,
  songsInSlot,
  type LineupSlot,
  type LineupSong,
} from "../types";
import { AddSongSheet, EditLinkSheet, SetDetailsSheet } from "./DjSheets";
import { LineupTimeline } from "./LineupTimeline";
import { BarsSheet, SlotSheet, SongSheet } from "./OwnerSheets";
import { GenreColumns, SetList, SongBank, placeNames, type SongControls } from "./SongRows";
import { useLineup } from "./useLineup";
import { useSongDrag, type DropTarget } from "./useSongDrag";
import "./lineup.css";

type Sheet =
  | { kind: "claim" | "set" | "slot"; slotId: string }
  | { kind: "new-slot" | "bars" }
  | { kind: "new-song" | "add-song"; title: string }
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
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [lift, setLift] = useState<Lift | null>(null);
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [view, setView] = useState<"time" | "genre">("time");
  const wide = useWide();
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [spoken, setSpoken] = useState("");
  const [dragging, setDragging] = useState(false);
  const { board, saving, notice, edit, claim, myLink, issueLink } = useLineup(
    dragging || lift !== null,
  );
  const { owner, slotId: mySlotId } = board.viewer;
  const slotById = (id: string | null) => board.slots.find((slot) => slot.id === id) ?? null;
  const songById = (id: string) => board.songs.find((song) => song.id === id);
  const target = owner ? (slotById(chosenId) ?? slotById(mySlotId)) : slotById(mySlotId);
  const targetId = target?.id;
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
        ? `Added to ${formatTime(slot.startsAt)}.${others.length ? ` Also: ${placeNames(others)}.` : ""}`
        : undefined,
    );
  };
  const takeOut = (songId: string, slotId: string) =>
    void edit({ type: "return-song", songId, slotId });

  const onDrop = (songId: string, from: string | null, over: DropTarget) => {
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
  const over =
    (lift?.tapped ? null : lift) ??
    (drag?.over?.slotId ? { songId: drag.songId, ...drag.over } : null);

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
    setView("time");
    // Wait for the time view to be on the page before scrolling to it.
    requestAnimationFrame(() => jump(`[data-slot-id="${slotId}"]`));
  };
  const close = () => setSheet(null);

  const isOpen = (slot: LineupSlot) =>
    opened[slot.id] ?? (wide || slot.id === mySlotId || slot.id === chosenId);

  const renderSet = (slot: LineupSlot) => {
    const songs = songsInSlot(board, slot);
    const clashes = songs.filter((song) => slotsPlaying(board, song).length > 1).length;
    const editable = mayEditSlot(slot.id);
    const dragOver = editable && over?.slotId === slot.id;
    const open = isOpen(slot);
    if (!wide && songs.length === 0 && !open && !dragOver) return null;
    return (
      <>
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${open ? "Hide" : "Show"} ${plural(songs.length, "song")}${clashes ? `, ${clashes} shared,` : ""} at ${formatTime(slot.startsAt)}`}
          onClick={() => setOpened((current) => ({ ...current, [slot.id]: !open }))}
          className="flex min-h-11 w-full items-center justify-between gap-2 font-mono text-xs lg:px-3"
        >
          <span className={wide && !open ? "sr-only" : ""}>
            {plural(songs.length, "song")}
            {clashes > 0 && <span className="lineup-clash"> ⚠ {clashes} shared</span>}
          </span>
          <span aria-hidden className="text-base">
            {open ? "−" : "+"}
          </span>
        </button>
        {(open || dragOver) && (
          <SetList
            board={board}
            slot={slot}
            controls={editable ? controls : null}
            insertAt={dragOver ? over : null}
            onPickUp={(songId) =>
              setLift({ songId, from: slot.id, slotId: slot.id, index: 0, tapped: true })
            }
            onPutDown={
              lift?.tapped && lift.slotId === slot.id ? (index) => putDown(lift, index) : null
            }
            onRemove={(songId) => takeOut(songId, slot.id)}
          />
        )}
      </>
    );
  };

  const renderActions = (slot: LineupSlot) => {
    if (owner) {
      return (
        <>
          {slot.claimable && (
            <button
              type="button"
              aria-pressed={target?.id === slot.id}
              onClick={() => setChosenId(target?.id === slot.id ? null : slot.id)}
              aria-label={`Add songs at ${formatTime(slot.startsAt)}`}
              className="lineup-link relative z-10"
            >
              {target?.id === slot.id ? "done" : "add songs"}
            </button>
          )}
          <button
            type="button"
            onClick={() => setSheet({ kind: "slot", slotId: slot.id })}
            aria-label={`Edit ${formatTime(slot.startsAt)}`}
            className="lineup-link lineup-tap"
          >
            edit
          </button>
        </>
      );
    }
    if (board.locked) return null;
    if (slot.id === mySlotId) {
      return (
        <button
          type="button"
          onClick={() => setSheet({ kind: "set", slotId: slot.id })}
          className="lineup-link lineup-tap"
        >
          edit
        </button>
      );
    }
    if (slot.djName || mySlotId || !slot.claimable) return null;
    return (
      <button
        type="button"
        onClick={() => setSheet({ kind: "claim", slotId: slot.id })}
        aria-label={`Claim ${formatTime(slot.startsAt)}`}
        className="lineup-link lineup-tap"
      >
        claim this time
      </button>
    );
  };

  const dragged = drag ? songById(drag.songId) : undefined;
  const list = {
    board,
    target: mayChange ? target : null,
    controls: listControls,
    onToggle: (songId: string) => {
      if (!target) return;
      if (target.songIds.includes(songId)) takeOut(songId, target.id);
      else place(songId, target.id, null, null);
    },
    onNew:
      owner || (mayChange && target)
        ? (title: string) => setSheet({ kind: owner ? "new-song" : "add-song", title })
        : null,
    onEdit: owner ? (song: LineupSong) => setSheet({ kind: "song", songId: song.id }) : null,
  };
  const intro = board.locked
    ? "The line-up is locked. Here’s the night."
    : mySlotId
      ? "Tap songs to add them. Drag to change the order."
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
          <p className="mt-3 border-l-4 border-[var(--shokoto-alert)] pl-3 font-serif">
            Your slot was changed, so this browser can’t edit it any more. Ask Abel for a new link.
          </p>
        )}

        <div className="mt-5 flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Organise by" className="flex">
            {(["time", "genre"] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={view === option}
                onClick={() => {
                  setLift(null);
                  setView(option);
                }}
                className="mh-action mh-action--secondary -ml-px first:ml-0 aria-pressed:bg-[var(--shokoto-gold)]"
              >
                by {option}
              </button>
            ))}
          </div>
          {view === "time" && !target && (
            <button type="button" onClick={() => jump("#songs")} className="mh-action lg:hidden">
              song bank ↓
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
                MC, sax, dance
              </button>
              <button
                type="button"
                aria-pressed={board.locked}
                disabled={saving}
                onClick={() =>
                  void edit(
                    { type: "set-locked", locked: !board.locked },
                    board.locked ? "DJs can edit again." : "Locked. Only you can edit now.",
                  )
                }
                className="mh-action"
              >
                {board.locked ? "unlock" : "lock line-up"}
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
            <GenreColumns {...list} />
          ) : (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-12 lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start lg:gap-6">
              <LineupTimeline
                board={board}
                dropSlotId={over?.slotId && mayEditSlot(over.slotId) ? over.slotId : null}
                mayDropOn={mayEditSlot}
                isOpen={isOpen}
                renderSet={renderSet}
                renderActions={renderActions}
              />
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
            view === "time" ? "lg:hidden" : "lg:px-8"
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
              {drag ? (
                "drop here to add"
              ) : (
                <>
                  {plural(target.songIds.length, "song")},{" "}
                  <span className="underline underline-offset-2">see set</span>
                </>
              )}
            </button>
            {view === "time" && (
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
          {dragged.title}
        </p>
      )}
      {renderSheet()}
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
    if (sheet.kind === "bars") return <BarsSheet {...common} />;
    if (sheet.kind === "new-song") {
      return <SongSheet {...common} song={null} title={sheet.title} />;
    }
    if (sheet.kind === "song") {
      const song = songById(sheet.songId);
      return song ? <SongSheet {...common} song={song} title="" /> : null;
    }
    if (sheet.kind === "add-song") {
      return target ? (
        <AddSongSheet
          slot={target}
          title={sheet.title}
          saving={saving}
          onClose={close}
          onSave={async (song) => {
            if (await edit({ type: "add-song", slotId: target.id, song }, `Added ${song.title}.`))
              close();
          }}
        />
      ) : null;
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
    if (!slot) return null;
    const mine = sheet.kind === "set";
    return (
      <SetDetailsSheet
        slot={slot}
        saving={saving}
        onClose={close}
        onRelease={
          mine
            ? async () => {
                if (
                  await edit({ type: "release-slot", slotId: slot.id }, "The slot is open again.")
                )
                  close();
              }
            : null
        }
        onLink={() =>
          void showLink(
            myLink(),
            "Your edit link",
            "Open this on another device to edit your slot there. Anyone who has it can change your set.",
          )
        }
        onSave={async (djName, vibe) => {
          if (mine) {
            if (await edit({ type: "save-set", slotId: slot.id, djName, vibe }, "Saved.")) close();
            return;
          }
          const link = await claim(slot.id, djName, vibe);
          // Lost the race: the message says who has it, and the board now shows what is left.
          if (!link) return close();
          setSheet({
            kind: "link",
            title: "It’s yours",
            link,
            explanation:
              "This browser can now edit your slot. Keep this private link to edit from anywhere else.",
          });
        }}
      />
    );
  }
}
