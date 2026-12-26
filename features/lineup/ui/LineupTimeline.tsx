import { useMemo, type CSSProperties, type ReactNode } from "react";

import {
  BAR_KINDS,
  buildTimeline,
  formatRange,
  formatTime,
  type LineupBar,
  type LineupBoard,
  type LineupSlot,
  type TimelineRow,
} from "../types";

export function barText(bar: LineupBar): string {
  const when =
    bar.endsAt - bar.startsAt < 5
      ? `at ${formatTime(bar.startsAt)}`
      : formatRange(bar.startsAt, bar.endsAt);
  return [bar.label, when, bar.note, bar.optional ? "(maybe)" : ""].filter(Boolean).join(" ");
}

/**
 * The night in time order: rows on a phone, columns side by side on a wide screen. Each bar runs
 * along the edge at its real time, and is also written out in the slot where it starts.
 */
type DragSet = (event: React.PointerEvent<HTMLElement>, slot: LineupSlot) => void;
export function LineupTimeline({
  onDragSet,
  board,
  dropSlotId,
  mayDropOn,
  isOpen,
  renderSet,
  renderDetails,
  renderActions,
}: {
  board: LineupBoard;
  dropSlotId: string | null;
  mayDropOn: (slotId: string) => boolean;
  /** Whether a slot shows its songs. On a wide screen a closed slot is a narrow column. */
  isOpen: (slot: LineupSlot) => boolean;
  renderSet: (slot: LineupSlot) => ReactNode;
  onDragSet?: DragSet;
  renderDetails: (slot: LineupSlot, cues: LineupBar[]) => ReactNode;
  renderActions: (slot: LineupSlot) => ReactNode;
}) {
  const rows = useMemo(() => buildTimeline(board.slots, board.bars), [board.slots, board.bars]);
  const lanes = BAR_KINDS.filter((kind) => board.bars.some((bar) => bar.kind === kind.id));

  return (
    <section aria-labelledby="lineup-timeline" className="lineup-time">
      <div className="lineup-time-head">
        <h2 id="lineup-timeline" className="font-mono text-sm font-bold lg:sr-only">
          who’s on when
        </h2>
        <div aria-hidden className="lineup-lanes font-mono text-[0.6875rem]">
          {lanes.map((lane) => (
            <span key={lane.id} className="lineup-lane-name">
              {lane.label}
            </span>
          ))}
        </div>
      </div>
      <ol className="lineup-slots">
        {rows.map((row) => (
          <TimelineItem
            key={row.key}
            row={row}
            lanes={lanes}
            onDragSet={onDragSet}
            details={
              row.slot &&
              renderDetails(
                row.slot,
                row.segments.filter((segment) => segment.starts).map((segment) => segment.bar),
              )
            }
            open={row.slot !== null && isOpen(row.slot)}
            dropActive={row.slot !== null && row.slot.id === dropSlotId}
            droppable={row.slot !== null && mayDropOn(row.slot.id)}
            set={row.slot ? renderSet(row.slot) : null}
            actions={row.slot ? renderActions(row.slot) : null}
          />
        ))}
      </ol>
    </section>
  );
}

function TimelineItem({
  onDragSet,
  row,
  lanes,
  details,
  open,
  dropActive,
  droppable,
  set,
  actions,
}: {
  onDragSet?: DragSet;
  row: TimelineRow;
  lanes: readonly { id: string }[];
  details: ReactNode;
  open: boolean;
  dropActive: boolean;
  droppable: boolean;
  set: ReactNode;
  actions: ReactNode;
}) {
  const { slot } = row;
  const starting = row.segments.filter((segment) => segment.starts);
  const time = formatTime(row.startsAt);
  return (
    <li
      className="lineup-slot"
      data-movable={slot?.djName && onDragSet ? "" : undefined}
      onPointerDown={
        slot?.djName && onDragSet
          ? (event) => {
              const el = event.target;
              if (
                !(el instanceof Element) ||
                el.closest(
                  ".lineup-slot-set,.lineup-lanes,input,details,button:not(.lineup-detail)",
                )
              )
                return;
              onDragSet(event, slot);
            }
          : undefined
      }
      data-gap={slot ? undefined : ""}
      data-closed={slot && !open ? "" : undefined}
      data-big={slot?.bigMoment ? "" : undefined}
      data-drop-slot={droppable ? slot?.id : undefined}
      data-drop-active={dropActive ? "" : undefined}
      data-slot-id={slot?.id}
    >
      <p className="lineup-slot-time font-mono">
        <span className="text-base font-bold tracking-tight lg:text-xl">{time.slice(0, -2)}</span>
        <span className="text-[0.6875rem] theme-muted">{time.slice(-2)}</span>
        <span className="sr-only">to {formatTime(row.endsAt)}</span>
      </p>
      <div className="lineup-slot-body">
        {slot ? (
          <>
            {slot.bigMoment && (
              <p className="font-mono text-[0.6875rem] font-bold">The big moment</p>
            )}
            {details}
          </>
        ) : (
          <p className="font-mono text-xs theme-muted">No DJ until {formatTime(row.endsAt)}</p>
        )}
        {!slot && starting.length > 0 && (
          <ul className="mt-2 space-y-0.5 font-mono text-xs">
            {starting.map(({ bar }) => (
              <li key={bar.id}>{barText(bar)}</li>
            ))}
          </ul>
        )}
        {actions && <div className="flex flex-wrap items-center gap-3 empty:hidden">{actions}</div>}
      </div>
      {set && <div className="lineup-slot-set">{set}</div>}
      <div aria-hidden className="lineup-lanes">
        {lanes.map((lane) => (
          <div key={lane.id} className="lineup-lane">
            {row.segments
              .filter((segment) => segment.bar.kind === lane.id)
              .map((segment) => (
                <span
                  key={segment.bar.id}
                  className="lineup-bar"
                  data-kind={segment.bar.kind}
                  data-optional={segment.bar.optional ? "" : undefined}
                  data-starts={segment.starts ? "" : undefined}
                  data-ends={segment.ends ? "" : undefined}
                  style={
                    { "--at": `${segment.top}%`, "--span": `${segment.height}%` } as CSSProperties
                  }
                />
              ))}
          </div>
        ))}
      </div>
    </li>
  );
}
