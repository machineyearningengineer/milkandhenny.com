import { useState } from "react";
import { formatTime, LINEUP_LIMITS, type LineupSlot, type SlotEdit } from "../types";
import { LineupIcon } from "./LineupIcon";

const labels = { djName: "DJ name", vibe: "Set title", sound: "Note" };
export function SlotDetails({
  slot,
  cues,
  editable,
  mine,
  save,
}: {
  slot: LineupSlot;
  cues: React.ReactNode[];
  editable: boolean;
  mine: boolean;
  save: (change: SlotEdit) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<SlotEdit | null>(null);
  const [busy, setBusy] = useState(false);
  function detail(field: SlotEdit["field"]) {
    const before = slot[field] ?? "";
    const content = before || (field === "sound" ? "Add note" : "Open");
    if (!editable) return before || (field === "djName" ? "Open" : null);
    const label = labels[field] + " at " + formatTime(slot.startsAt);
    if (draft?.field !== field)
      return (
        <button
          type="button"
          className="lineup-detail"
          aria-label={"Edit " + label}
          disabled={busy || draft !== null}
          onClick={() =>
            setDraft({ type: "edit-detail", field, slotId: slot.id, before, value: before })
          }
        >
          {content}
        </button>
      );
    const change = draft;
    return (
      <span
        className="flex flex-wrap items-center justify-end gap-1 py-1"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !busy) setDraft(null);
        }}
      >
        <input
          ref={focusDetail}
          aria-label={label}
          className="min-w-0 basis-full font-serif text-base font-normal"
          value={change.value}
          disabled={busy}
          maxLength={LINEUP_LIMITS[field === "djName" ? "name" : field]}
          onChange={(event) => setDraft({ ...change, value: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void commit();
            }
          }}
        />
        <button
          type="button"
          className="grid size-10 place-items-center"
          aria-label={"Save " + label}
          disabled={busy || (!change.value.trim() && field !== "sound")}
          onClick={commit}
        >
          <LineupIcon name="added" />
        </button>
        <button
          type="button"
          className="grid size-10 place-items-center"
          aria-label="Cancel edit"
          disabled={busy}
          onClick={() => setDraft(null)}
        >
          <LineupIcon name="remove" />
        </button>
      </span>
    );
    async function commit() {
      if (busy || (!change.value.trim() && field !== "sound")) return;
      setBusy(true);
      if (change.value.trim() === change.before || (await save(change))) setDraft(null);
      setBusy(false);
    }
  }
  return (
    <div className="lineup-details font-serif text-sm leading-snug [overflow-wrap:anywhere]">
      <h3 className="text-lg font-semibold leading-tight tracking-tight">
        {detail(slot.claimable ? "djName" : "vibe")}
        {mine && !draft && <span className="font-mono text-xs font-normal"> (you)</span>}
      </h3>
      <div>{slot.claimable ? detail("vibe") : "Pre-made mix"}</div>
      {(slot.sound || editable || cues.length > 0) && (
        <div className="lineup-notes">
          {(slot.sound || editable) && <div>{detail("sound")}</div>}
          {cues}
        </div>
      )}
    </div>
  );
}
function focusDetail(input: HTMLInputElement | null) {
  input?.select();
}
