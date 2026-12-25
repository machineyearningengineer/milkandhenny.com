import { useState, type FormEvent } from "react";

import { canUseNativeShare, copyText, shareOrCopy } from "@/lib/client/share";
import { LINEUP_LIMITS, formatRange, formatTime, type LineupSlot, type SongInput } from "../types";
import { LineupSheet, SheetField } from "./LineupSheet";

const submit = (action: () => Promise<unknown>) => (event: FormEvent) => {
  event.preventDefault();
  void action();
};

/** Takes an open slot, or edits the name and title on one already taken. */
export function SetDetailsSheet({
  slot,
  saving,
  onSave,
  onRelease,
  onLink,
  onClose,
}: {
  slot: LineupSlot;
  saving: boolean;
  onSave: (name: string, vibe: string) => Promise<unknown>;
  /** Present once the slot is claimed. */
  onRelease: (() => void) | null;
  onLink: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(slot.djName ?? "");
  const [vibe, setVibe] = useState(slot.vibe);
  return (
    <LineupSheet
      title={onRelease ? "Your slot" : `Claim ${formatRange(slot.startsAt, slot.endsAt)}`}
      onClose={onClose}
    >
      <form className="mt-4 space-y-4" onSubmit={submit(() => onSave(name, vibe))}>
        <SheetField label="Your DJ name, shown on the line-up">
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={LINEUP_LIMITS.name}
            autoComplete="off"
          />
        </SheetField>
        <SheetField label="Name your vibe">
          <input
            value={vibe}
            onChange={(event) => setVibe(event.target.value)}
            maxLength={LINEUP_LIMITS.vibe}
            placeholder={slot.defaultVibe}
          />
        </SheetField>
        <button
          type="submit"
          disabled={saving || !name.trim()}
          className="mh-action mh-action--primary min-h-12 w-full disabled:opacity-40"
        >
          {onRelease ? "save" : "claim this slot"}
        </button>
        {onRelease && (
          <div className="flex justify-between">
            <button
              type="button"
              onClick={onLink}
              disabled={saving}
              className="mh-action mh-action--quiet"
            >
              edit on another device
            </button>
            <button
              type="button"
              onClick={onRelease}
              disabled={saving}
              className="mh-action mh-action--quiet"
            >
              give up this slot
            </button>
          </div>
        )}
      </form>
    </LineupSheet>
  );
}

/** The private edit link, straight after claiming and whenever it is asked for again. */
export function EditLinkSheet({
  title,
  link,
  explanation,
  onClose,
}: {
  title: string;
  link: string;
  explanation: string;
  onClose: () => void;
}) {
  const [status, setStatus] = useState("");
  const report = (copied: boolean) => setStatus(copied ? "Copied." : "Select the link to copy it.");
  return (
    <LineupSheet title={title} onClose={onClose}>
      <p className="mt-2 font-serif">{explanation}</p>
      <input
        readOnly
        value={link}
        aria-label="Private edit link"
        onFocus={(event) => event.target.select()}
        className="mt-4 font-mono"
      />
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={() => void copyText(link).then(report)}
          className="mh-action mh-action--primary min-h-12 flex-1"
        >
          copy link
        </button>
        {canUseNativeShare({ coarsePointerOnly: true }) && (
          <button
            type="button"
            onClick={() =>
              void shareOrCopy({ title: "My Shiny Shokoto slot", url: link }).then((result) => {
                if (result === "copied" || result === "failed") report(result === "copied");
              })
            }
            className="mh-action mh-action--secondary min-h-12 flex-1"
          >
            send to myself
          </button>
        )}
      </div>
      <p role="status" className="mt-2 min-h-5 font-mono text-xs">
        {status}
      </p>
      <button type="button" onClick={onClose} className="mh-action mh-action--quiet w-full">
        done
      </button>
    </LineupSheet>
  );
}

export function AddSongSheet({
  slot,
  title,
  saving,
  onSave,
  onClose,
}: {
  slot: LineupSlot;
  /** What they searched for and did not find. */
  title: string;
  saving: boolean;
  onSave: (song: SongInput) => Promise<unknown>;
  onClose: () => void;
}) {
  const [song, setSong] = useState<SongInput>({ title, artist: "", link: "" });
  return (
    <LineupSheet title="Add another song" onClose={onClose}>
      <p className="mt-1 font-serif theme-muted">
        It goes at the end of the {formatTime(slot.startsAt)} set.
      </p>
      <form className="mt-4 space-y-4" onSubmit={submit(() => onSave(song))}>
        <SongFields song={song} onChange={setSong} />
        <button
          type="submit"
          disabled={saving || !song.title.trim() || !song.artist.trim()}
          className="mh-action mh-action--primary min-h-12 w-full disabled:opacity-40"
        >
          add song
        </button>
      </form>
    </LineupSheet>
  );
}

export function SongFields<T extends SongInput>({
  song,
  onChange,
}: {
  song: T;
  onChange: (song: T) => void;
}) {
  return (
    <>
      <SheetField label="Song title">
        <input
          value={song.title}
          onChange={(event) => onChange({ ...song, title: event.target.value })}
          required
          maxLength={LINEUP_LIMITS.title}
        />
      </SheetField>
      <SheetField label="Artist">
        <input
          value={song.artist}
          onChange={(event) => onChange({ ...song, artist: event.target.value })}
          required
          maxLength={LINEUP_LIMITS.artist}
        />
      </SheetField>
      <SheetField label="Link, if you have one (Spotify, Apple Music, YouTube…)">
        <input
          value={song.link}
          onChange={(event) => onChange({ ...song, link: event.target.value })}
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          maxLength={LINEUP_LIMITS.link}
        />
      </SheetField>
    </>
  );
}
