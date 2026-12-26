import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";

export type DropTarget = { slotId: string; index: number | null } | { slotId: null };
export type DragState = {
  songId: string;
  /** The set it was picked up from, or null when it came from the song bank. */
  from: string | null;
  x: number;
  y: number;
  over: DropTarget | null;
};

const START_DISTANCE = 6;
const SCROLL_EDGE = 72;
const SCROLL_STEP = 14;
/** A song dragged from the bank crosses the columns' edge, which must not set them moving. */
const SCROLL_AFTER_MS = 350;

/** What is under the pointer. `data-song-id` rows inside a slot decide where the song lands. */
function targetAt(x: number, y: number, songId: string): DropTarget | null {
  const element = document.elementFromPoint(x, y);
  const slot = element?.closest<HTMLElement>("[data-drop-slot]");
  if (slot?.dataset.dropSlot) {
    const rows = [...slot.querySelectorAll<HTMLElement>("[data-set-song]")].filter(
      (row) => row.dataset.setSong !== songId,
    );
    if (rows.length === 0) return { slotId: slot.dataset.dropSlot, index: null };
    const index = rows.findIndex((row) => {
      const box = row.getBoundingClientRect();
      return y < box.top + box.height / 2;
    });
    return { slotId: slot.dataset.dropSlot, index: index < 0 ? rows.length : index };
  }
  return element?.closest("[data-drop-list]") ? { slotId: null } : null;
}

function scrollParent(x: number, y: number, axis: "x" | "y"): Element {
  let element = document.elementFromPoint(x, y);
  while (element && element !== document.documentElement && element !== document.body) {
    const style = getComputedStyle(element);
    const overflow = axis === "y" ? style.overflowY : style.overflowX;
    const room =
      axis === "y"
        ? element.scrollHeight > element.clientHeight
        : element.scrollWidth > element.clientWidth;
    if (room && (overflow === "auto" || overflow === "scroll")) return element;
    element = element.parentElement;
  }
  return document.scrollingElement ?? document.documentElement;
}

/** Which way to scroll when the pointer rests near an edge: back, on, or not at all. */
const edgeStep = (at: number, from: number, to: number) =>
  at < from + SCROLL_EDGE ? -SCROLL_STEP : at > to - SCROLL_EDGE ? SCROLL_STEP : 0;

/**
 * Pointer dragging for mouse, pen and touch. Browser drag-and-drop never fires from a finger, so
 * this follows the pointer itself. Touch starts from the handle only, which leaves the rest of the
 * row free to scroll the page.
 */
export function useSongDrag(
  onDrop: (songId: string, from: string | null, target: DropTarget) => void,
) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const start = useRef<{
    songId: string;
    from: string | null;
    pointerId: number;
    holdUntil?: number;
    detach?: () => void;
    x: number;
    y: number;
  } | null>(null);
  const live = useRef<DragState | null>(null);
  const drop = useEffectEvent(onDrop);

  const update = useCallback((next: DragState | null) => {
    live.current = next;
    setDrag(next);
  }, []);

  const begin = useCallback(
    (event: React.PointerEvent<HTMLElement>, songId: string, from: string | null) => {
      if (event.button !== 0 || !event.isPrimary) return;
      const element = event.target instanceof Element ? event.target : null;
      const handle = element?.closest("[data-drag-handle]");
      if (
        !songId.startsWith("dj:") &&
        !handle &&
        (event.pointerType !== "mouse" ||
          element?.closest("a, button:not(.lineup-pick), input, details"))
      )
        return;
      // A vertical swipe scrolls normally. After a deliberate hold, only this
      // gesture belongs to the set, leaving the rest of the page scrollable.
      const touchSet = songId.startsWith("dj:") && event.pointerType === "touch";
      const holdUntil = touchSet ? performance.now() + 320 : undefined;
      const row = event.currentTarget;
      const keepDrag = (touch: TouchEvent) => {
        if (
          holdUntil &&
          performance.now() >= holdUntil &&
          touch.touches.length === 1 &&
          touch.cancelable
        )
          touch.preventDefault();
      };
      if (touchSet) row.addEventListener("touchmove", keepDrag, { passive: false });
      start.current = {
        holdUntil,
        detach: touchSet ? () => row.removeEventListener("touchmove", keepDrag) : undefined,
        songId,
        from,
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
      };
    },
    [],
  );

  useEffect(() => {
    let frame = 0;
    let atEdgeSince: number | null = null;
    const finish = () => {
      start.current?.detach?.();
      start.current = null;
      cancelAnimationFrame(frame);
      frame = 0;
      atEdgeSince = null;
      document.documentElement.classList.remove("lineup-dragging");
      if (live.current) update(null);
    };
    const autoScroll = (now: number) => {
      const current = live.current;
      if (!current) return;
      const { x, y } = current;
      // The tray sits on the bottom edge; resting on it means "drop here", not "scroll".
      if (!document.elementFromPoint(x, y)?.closest(".lineup-tray")) {
        const down = scrollParent(x, y, "y");
        const across = scrollParent(x, y, "x");
        const page = document.scrollingElement;
        const tall =
          down === page ? { top: 0, bottom: window.innerHeight } : down.getBoundingClientRect();
        const stepDown = edgeStep(y, tall.top, tall.bottom);
        // The page itself never scrolls sideways.
        const wide = across.getBoundingClientRect();
        const stepAcross = across === page ? 0 : edgeStep(x, wide.left, wide.right);
        atEdgeSince = stepDown || stepAcross ? (atEdgeSince ?? now) : null;
        if (atEdgeSince !== null && now - atEdgeSince >= SCROLL_AFTER_MS) {
          down.scrollTop += stepDown;
          across.scrollLeft += stepAcross;
        }
        update({ ...current, over: targetAt(x, y, current.songId) });
      }
      frame = requestAnimationFrame(autoScroll);
    };
    const move = (event: PointerEvent) => {
      const from = start.current;
      if (!from || event.pointerId !== from.pointerId) return;
      const { clientX: x, clientY: y } = event;
      if (!live.current) {
        if (Math.hypot(x - from.x, y - from.y) < START_DISTANCE) return;
        if (from.holdUntil && performance.now() < from.holdUntil) {
          finish();
          return;
        }
        document.documentElement.classList.add("lineup-dragging");
        window.getSelection()?.removeAllRanges();
        frame = requestAnimationFrame(autoScroll);
      }
      update({ songId: from.songId, from: from.from, x, y, over: targetAt(x, y, from.songId) });
    };
    const up = (event: PointerEvent) => {
      if (event.pointerId !== start.current?.pointerId) return;
      const current = live.current;
      finish();
      if (!current) return;
      // Letting go over the row it came from also counts as a click, which would add the song.
      const swallow = (click: MouseEvent) => {
        click.preventDefault();
        click.stopPropagation();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }));
      if (current.over) drop(current.songId, current.from, current.over);
    };
    const cancel = (event: PointerEvent) => {
      if (event.pointerId === start.current?.pointerId) finish();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && live.current) finish();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", finish);
    return () => {
      finish();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", finish);
    };
  }, [update]);

  return { drag, begin };
}
