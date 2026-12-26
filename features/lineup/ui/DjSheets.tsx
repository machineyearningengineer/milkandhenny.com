import { useState } from "react";

import { canUseNativeShare, copyText, shareOrCopy } from "@/lib/client/share";
import { LINEUP_LIMITS, type SongInput } from "../types";
import { LineupSheet, SheetField } from "./LineupSheet";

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
