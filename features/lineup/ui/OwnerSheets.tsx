import { useState } from "react";

import { AppSelect } from "@/components/AppSelect";
import {
  BAR_KINDS,
  LINEUP_LIMITS,
  SONG_GROUPS,
  formatRange,
  formatTime,
  fromTimeInput,
  toTimeInput,
  type BarKind,
  type LineupAction,
  type LineupBar,
  type LineupBoard,
  type LineupSlot,
  type LineupSong,
  type OwnerSongInput,
  type SongGroup,
} from "../types";
import { SongFields } from "./DjSheets";
import { LineupSheet, SheetCheckbox, SheetField } from "./LineupSheet";

type Edit = (action: LineupAction, done?: string) => Promise<boolean>;
type SheetProps = { board: LineupBoard; saving: boolean; edit: Edit; onClose: () => void };

function TimeFields({
  start,
  end,
  onStart,
  onEnd,
}: {
  start: string;
  end: string;
  onStart: (value: string) => void;
  onEnd: (value: string) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <SheetField label="Starts">
        <input type="time" required value={start} onChange={(e) => onStart(e.target.value)} />
      </SheetField>
      <SheetField label="Ends">
        <input type="time" required value={end} onChange={(e) => onEnd(e.target.value)} />
      </SheetField>
    </div>
  );
}

/** A delete or undo that asks once more in place, instead of stacking a second dialog. */
function ConfirmButton({
  label,
  confirm,
  disabled,
  onConfirm,
}: {
  label: string;
  confirm: string;
  disabled: boolean;
  onConfirm: () => void;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => (asking ? onConfirm() : setAsking(true))}
      onBlur={() => setAsking(false)}
      className="mh-action w-full border-[var(--shokoto-alert)] text-[var(--shokoto-alert)]"
    >
      {asking ? confirm : label}
    </button>
  );
}

const SaveButton = ({ saving, label }: { saving: boolean; label: string }) => (
  <button
    type="submit"
    disabled={saving}
    className="mh-action mh-action--primary min-h-12 w-full disabled:opacity-40"
  >
    {label}
  </button>
);

export function SlotSheet({
  slot,
  board,
  saving,
  edit,
  onIssueLink,
  onClose,
}: SheetProps & { slot: LineupSlot | null; onIssueLink: (slot: LineupSlot) => void }) {
  const lastEnd = Math.max(22 * 60, ...board.slots.map((other) => other.endsAt));
  const [start, setStart] = useState(toTimeInput(slot?.startsAt ?? lastEnd));
  const [end, setEnd] = useState(toTimeInput(slot?.endsAt ?? lastEnd + 30));
  const [initial] = useState(() =>
    slot ? { djName: slot.djName, vibe: slot.vibe, sound: slot.sound } : undefined,
  );
  const [vibe, setVibe] = useState(slot?.vibe ?? "");
  const [sound, setSound] = useState(slot?.sound ?? "");
  const [djName, setDjName] = useState(slot?.djName ?? "");
  const [bigMoment, setBigMoment] = useState(slot?.bigMoment ?? false);
  const [claimable, setClaimable] = useState(slot?.claimable ?? true);
  const run = async (action: LineupAction, done: string) => {
    if (await edit(action, done)) onClose();
  };
  const startsAt = fromTimeInput(start);
  const endsAt = fromTimeInput(end, true);
  const clash =
    startsAt !== null && endsAt !== null
      ? board.slots.find(
          (other) => other.id !== slot?.id && other.startsAt < endsAt && other.endsAt > startsAt,
        )
      : undefined;

  return (
    <LineupSheet title={slot ? "Edit slot" : "Add a slot"} onClose={onClose}>
      <form
        className="mt-4 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void run(
            {
              type: "save-slot",
              initial,
              slotId: slot?.id ?? null,
              slot: {
                startsAt: startsAt ?? 0,
                endsAt: endsAt ?? 0,
                vibe,
                sound,
                djName,
                bigMoment,
                claimable,
              },
            },
            "Slot saved.",
          );
        }}
      >
        <TimeFields start={start} end={end} onStart={setStart} onEnd={setEnd} />
        {clash && (
          <p className="font-mono text-xs text-[var(--shokoto-alert)]">
            This overlaps {clash.vibe}, {formatRange(clash.startsAt, clash.endsAt)}.
          </p>
        )}
        <SheetField label="Set title">
          <input
            required
            value={vibe}
            maxLength={LINEUP_LIMITS.vibe}
            onChange={(event) => setVibe(event.target.value)}
          />
        </SheetField>
        <SheetField label="Time slot note (optional)">
          <input
            value={sound}
            maxLength={LINEUP_LIMITS.sound}
            onChange={(event) => setSound(event.target.value)}
          />
        </SheetField>
        {claimable && (
          <SheetField label="DJ name, blank while open">
            <input
              value={djName}
              maxLength={LINEUP_LIMITS.name}
              onChange={(event) => setDjName(event.target.value)}
            />
          </SheetField>
        )}
        {!slot?.djName && (
          <SheetCheckbox
            label="DJs can claim this slot"
            checked={claimable}
            onChange={(next) => {
              setClaimable(next);
              if (!next) setDjName("");
            }}
          />
        )}
        <SheetCheckbox label="The big moment" checked={bigMoment} onChange={setBigMoment} />
        <SaveButton saving={saving} label="save slot" />
      </form>
      {slot && (
        <div className="mt-5 border-t border-[var(--stone-300)] pt-5">
          {slot.djName ? (
            <>
              <SheetField label={`Move ${slot.djName} to`}>
                <AppSelect
                  value=""
                  ariaLabel={`Move ${slot.djName} to`}
                  tone="cream"
                  variant="field"
                  className="w-full"
                  disabled={saving}
                  options={[
                    { value: "", label: "choose a slot", disabled: true },
                    ...board.slots
                      .filter((other) => other.id !== slot.id && other.claimable)
                      .map((other) => ({
                        value: other.id,
                        label: `${formatTime(other.startsAt)}${other.djName ? ` (swap with ${other.djName})` : ""}`,
                      })),
                  ]}
                  onValueChange={(toSlotId) =>
                    void run(
                      {
                        type: "move-claim",
                        fromSlotId: slot.id,
                        toSlotId,
                        expectedNames: [
                          slot.djName,
                          board.slots.find((other) => other.id === toSlotId)?.djName ?? null,
                        ],
                      },
                      "Moved.",
                    )
                  }
                />
              </SheetField>
              <button
                type="button"
                disabled={saving}
                onClick={() => onIssueLink(slot)}
                className="mh-action mh-action--secondary w-full"
              >
                make a new edit link
              </button>
              <ConfirmButton
                label="undo claim"
                confirm={`tap again to remove ${slot.djName}`}
                disabled={saving}
                onConfirm={() =>
                  void run({ type: "release-slot", slotId: slot.id }, "The slot is open again.")
                }
              />
            </>
          ) : (
            <ConfirmButton
              label="delete slot"
              confirm="tap again to delete"
              disabled={saving}
              onConfirm={() => void run({ type: "delete-slot", slotId: slot.id }, "Slot deleted.")}
            />
          )}
        </div>
      )}
    </LineupSheet>
  );
}

/** Lists the MC, sax and dance bars, and edits one at a time. */
export function BarsSheet({
  board,
  saving,
  edit,
  onClose,
  initial,
}: SheetProps & { initial?: LineupBar }) {
  const [editing, setEditing] = useState<LineupBar | "new" | null>(initial ?? null);
  if (editing) {
    return (
      <BarForm
        key={editing === "new" ? "new" : editing.id}
        bar={editing === "new" ? null : editing}
        saving={saving}
        edit={edit}
        onClose={initial ? onClose : () => setEditing(null)}
      />
    );
  }
  return (
    <LineupSheet title="MC, sax and dance" onClose={onClose}>
      <ul className="mt-3 border-t border-[var(--stone-300)]">
        {board.bars.map((bar) => (
          <li key={bar.id} className="border-b border-[var(--stone-300)]">
            <button
              type="button"
              onClick={() => setEditing(bar)}
              className="flex min-h-14 w-full items-center justify-between gap-3 text-left"
            >
              <span className="font-serif text-lg">
                {bar.label}
                {bar.optional ? " (maybe)" : ""}
              </span>
              <span className="font-mono text-xs">{formatRange(bar.startsAt, bar.endsAt)}</span>
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() => setEditing("new")}
        className="mh-action mh-action--secondary mt-4 w-full"
      >
        add another
      </button>
    </LineupSheet>
  );
}

function BarForm({
  bar,
  saving,
  edit,
  onClose,
}: Omit<SheetProps, "board"> & { bar: LineupBar | null }) {
  const [kind, setKind] = useState<BarKind>(bar?.kind ?? "mc");
  const [label, setLabel] = useState(bar?.label ?? "");
  const [start, setStart] = useState(toTimeInput(bar?.startsAt ?? 23 * 60));
  const [end, setEnd] = useState(toTimeInput(bar?.endsAt ?? 23 * 60 + 30));
  const [note, setNote] = useState(bar?.note ?? "");
  const [optional, setOptional] = useState(bar?.optional ?? false);
  const run = async (action: LineupAction, done: string) => {
    if (await edit(action, done)) onClose();
  };
  return (
    <LineupSheet title={bar ? `Edit ${bar.label}` : "Add to the timeline"} onClose={onClose}>
      <form
        className="mt-4 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void run(
            {
              type: "save-bar",
              barId: bar?.id ?? null,
              bar: {
                kind,
                label,
                startsAt: fromTimeInput(start) ?? 0,
                endsAt: fromTimeInput(end, true) ?? 0,
                note,
                optional,
              },
            },
            "Saved.",
          );
        }}
      >
        <SheetField label="Column">
          <AppSelect
            value={kind}
            ariaLabel="Column"
            tone="cream"
            variant="field"
            className="w-full"
            options={BAR_KINDS.map((option) => ({ value: option.id, label: option.label }))}
            onValueChange={(value) =>
              setKind(BAR_KINDS.find((option) => option.id === value)?.id ?? kind)
            }
          />
        </SheetField>
        <SheetField label="Name">
          <input
            required
            value={label}
            maxLength={LINEUP_LIMITS.name}
            onChange={(event) => setLabel(event.target.value)}
          />
        </SheetField>
        <TimeFields start={start} end={end} onStart={setStart} onEnd={setEnd} />
        <SheetField label="Note">
          <input
            value={note}
            maxLength={LINEUP_LIMITS.note}
            onChange={(event) => setNote(event.target.value)}
          />
        </SheetField>
        <SheetCheckbox label="Not certain yet" checked={optional} onChange={setOptional} />
        <SaveButton saving={saving} label="save" />
        {bar && (
          <ConfirmButton
            label="delete"
            confirm="tap again to delete"
            disabled={saving}
            onConfirm={() => void run({ type: "delete-bar", barId: bar.id }, "Deleted.")}
          />
        )}
      </form>
    </LineupSheet>
  );
}

export function SongSheet({
  song,
  title,
  saving,
  edit,
  onClose,
}: Omit<SheetProps, "board"> & { song: LineupSong | null; title: string }) {
  const [fields, setFields] = useState<OwnerSongInput>({
    title: song?.title ?? title,
    artist: song?.artist ?? "",
    link: song?.link ?? "",
    group: song?.group ?? "warm-up",
    favourite: song?.favourite ?? false,
    mustPlay: song?.mustPlay ?? false,
    inMix: song?.inMix ?? false,
  });
  const run = async (action: LineupAction, done: string) => {
    if (await edit(action, done)) onClose();
  };
  const groupOf = (value: string): SongGroup =>
    SONG_GROUPS.find((group) => group.id === value)?.id ?? fields.group;
  return (
    <LineupSheet title={song ? "Edit song" : "Add a song to the list"} onClose={onClose}>
      <form
        className="mt-4 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void run({ type: "save-song", songId: song?.id ?? null, song: fields }, "Song saved.");
        }}
      >
        <SongFields song={fields} onChange={setFields} />
        <SheetField label="Genre">
          <AppSelect
            value={fields.group}
            ariaLabel="Genre"
            tone="cream"
            variant="field"
            className="w-full"
            options={SONG_GROUPS.map((group) => ({ value: group.id, label: group.label }))}
            onValueChange={(value) => setFields({ ...fields, group: groupOf(value) })}
          />
        </SheetField>
        <div>
          <SheetCheckbox
            label="Abel’s pick"
            checked={fields.favourite}
            onChange={(favourite) => setFields({ ...fields, favourite })}
          />
          <SheetCheckbox
            label="Must play"
            checked={fields.mustPlay}
            onChange={(mustPlay) => setFields({ ...fields, mustPlay })}
          />
          <SheetCheckbox
            label="In the pre-made mix"
            checked={fields.inMix}
            onChange={(inMix) => setFields({ ...fields, inMix })}
          />
        </div>
        <SaveButton saving={saving} label="save song" />
      </form>
      {song && (
        <div className="mt-5 border-t border-[var(--stone-300)] pt-5">
          <ConfirmButton
            label="delete song"
            confirm="tap again to delete"
            disabled={saving}
            onConfirm={() => void run({ type: "delete-song", songId: song.id }, "Song deleted.")}
          />
        </div>
      )}
    </LineupSheet>
  );
}
