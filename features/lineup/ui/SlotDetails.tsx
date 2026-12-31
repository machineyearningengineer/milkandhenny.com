import { useState } from "react";
import { formatTime, LINEUP_LIMITS, type LineupSlot, type SlotEdit } from "../types";
import { LineupIcon } from "./LineupIcon";

const labels = { djName: "DJ name", vibe: "Set title", sound: "Note" };
export function SlotDetails({
  slot,
  cues,
  claiming,
  onHighlight,
  editable,
  mine,
  save,
}: {
  slot: LineupSlot;
  cues: React.ReactNode[];
  claiming: React.ReactNode;
  onHighlight?: () => void;
  editable: boolean;
  mine: boolean;
  save: (change: SlotEdit) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<SlotEdit | null>(null);
  const [busy, setBusy] = useState(false);
  function detail(field: SlotEdit["field"]) {
    const before = slot[field] ?? "";
    const content = before || (field === "sound" ? "Add note" : "Open");
    // Leave the saved notes and any custom set titles intact.
    if (
      !editable &&
      slot.startsAt === 1320 &&
      field === "sound" &&
      before === "afro R&B, then old-school afrobeats from about 10:30"
    )
      return "Thinking R&B and a little pop to start, easing into old-school Afrobeats.";
    if (!editable && field === "vibe" && before === slot.defaultVibe) {
      if (slot.startsAt === 1380 && before === "Perreo") return "Reggaeton into dancehall";
      if (slot.startsAt === 1410 && before === "Bashment ting")
        return "Bashment with room for reggaeton";
    }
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
        className="flex min-w-0 items-center gap-0.5"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !busy) setDraft(null);
        }}
      >
        <textarea
          rows={1}
          enterKeyHint="done"
          ref={focusDetail}
          aria-label={label}
          className="lineup-inline"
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
          className="grid size-8 shrink-0 place-items-center"
          aria-label={"Save " + label}
          disabled={busy || (!change.value.trim() && field !== "sound")}
          onClick={commit}
        >
          <LineupIcon name="added" />
        </button>
        <button
          type="button"
          className="grid size-8 shrink-0 place-items-center"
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
      {slot.bigMoment &&
        (onHighlight ? (
          <button
            type="button"
            className="lineup-highlight"
            onClick={onHighlight}
            aria-label="The big moment, edit slot settings"
          >
            The big moment
          </button>
        ) : (
          <p className="lineup-highlight">The big moment</p>
        ))}
      <h3 className="text-lg font-semibold leading-tight tracking-tight">
        {claiming ?? detail(slot.claimable ? "djName" : "vibe")}
        {mine && !draft && <span className="font-mono text-xs font-normal"> (you)</span>}
      </h3>
      <div className="lineup-title">
        {slot.claimable ? (
          <>
            <span className="lineup-caption">Set</span>
            <div className="min-w-0 flex-1">{detail("vibe")}</div>
          </>
        ) : (
          "Pre-made mix"
        )}
      </div>
      {(slot.sound || editable || cues.length > 0) && (
        <div className="lineup-notes">
          {(slot.sound || editable) && (
            <div>
              {(slot.sound || draft?.field === "sound") && (
                <span className="lineup-caption block">Note</span>
              )}
              {detail("sound")}
            </div>
          )}
          {cues.length > 0 && <span className="lineup-caption mt-1">Timed cues</span>}
          {cues}
        </div>
      )}
    </div>
  );
}
function focusDetail(input: HTMLTextAreaElement | null) {
  input?.select();
}
