"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { playFeedback, primeFeedback } from "@/lib/client/feedback";
import { qrArtSvg } from "@/lib/shared/qr-art";
import {
  ScannerCompanion,
  ScannerHeader,
  ScannerMatches,
  ScannerResult,
  ScannerSearch,
  ScannerSlot,
  ScannerUndo,
} from "./ScannerChrome";

/**
 * A go at the scanner before the doors open, with made-up guests.
 *
 * It is drawn from the same pieces as the real scanner, so nothing has to be learnt twice,
 * and it never talks to the server: whatever is pressed here, nobody is let in.
 */

type Station = "door" | "checkpoint";

const seenKey = (station: Station) => `mah:scanner-practice:v1:${station}`;

/** Opens by itself the first time a phone is used at this kind of station. After that it waits behind "?". */
export function usePractice(station: Station) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(seenKey(station))) return;
      localStorage.setItem(seenKey(station), "1");
      setOpen(true);
    } catch {
      // A phone that can't remember would be shown this on every reload, so it is left to "?".
    }
  }, [station]);

  const close = useCallback(() => setOpen(false), []);
  const button = (
    <button
      type="button"
      aria-label="How this works"
      onClick={() => setOpen(true)}
      className="size-11 shrink-0 rounded-full border theme-border-strong font-mono text-base text-foreground transition-opacity hover:opacity-70"
    >
      ?
    </button>
  );
  return { open, close, button };
}

type LessonProps = {
  /** They have done the thing. */
  done: boolean;
  onDone: () => void;
};

type Lesson = {
  title: string;
  ask: string;
  /** What to take away, once it is done. */
  learnt: string;
  Try: (props: LessonProps) => ReactNode;
};

const picture = qrArtSvg("milk & henny practice");

/** The camera, with somebody already holding their phone up to it. */
function PretendCamera({ onCode, used }: { onCode: () => void; used: boolean }) {
  const [looking, setLooking] = useState(false);
  const onCodeRef = useRef(onCode);
  useEffect(() => {
    onCodeRef.current = onCode;
  }, [onCode]);
  useEffect(() => {
    if (!looking) return;
    const timer = setTimeout(() => onCodeRef.current(), 700);
    return () => clearTimeout(timer);
  }, [looking]);

  return (
    <div className="relative mt-4 aspect-[4/3] w-full overflow-hidden rounded-2xl border theme-border-strong bg-black">
      {looking || used ? (
        <div className="absolute left-1/2 top-1/2 flex aspect-square h-[76%] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-xl border-2 border-white/70">
          <div
            aria-hidden="true"
            className="size-[78%] rounded-lg bg-white p-2 text-black [&_svg]:size-full"
            dangerouslySetInnerHTML={{ __html: picture }}
          />
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setLooking(true)}
          className="absolute inset-0 flex items-center justify-center font-mono text-base text-white"
        >
          <span className="rounded-lg border border-white/70 px-5 py-3">tap to scan</span>
        </button>
      )}
    </div>
  );
}

function ScanOne({ done, onDone }: LessonProps) {
  return (
    <>
      <PretendCamera
        used={done}
        onCode={() => {
          playFeedback("check-in");
          onDone();
        }}
      />
      <ScannerSlot>
        {done && <ScannerResult tone="positive" label="checked in" title="Ada Obi" />}
      </ScannerSlot>
    </>
  );
}

function LetInCompanion({ done, onDone }: LessonProps) {
  return (
    <ScannerResult tone="positive" label="checked in" title="Ada Obi">
      <div className="mt-4 border-t border-current/40 pt-3 font-mono text-foreground">
        <p className="text-xs">Their +1</p>
        <ul>
          <ScannerCompanion
            name="Kemi Ade"
            inside={done}
            onLetIn={() => {
              playFeedback("check-in");
              onDone();
            }}
          />
        </ul>
      </div>
    </ScannerResult>
  );
}

const GUESTS = ["Bola James", "Tunde Bello", "Zara Cole"];

function FindByName({ done, onDone }: LessonProps) {
  const [query, setQuery] = useState("");
  const typed = query.trim().toLowerCase();
  if (done) {
    return (
      <ScannerSlot>
        <ScannerResult tone="positive" label="checked in" title="Tunde Bello" />
      </ScannerSlot>
    );
  }
  const found = GUESTS.filter((name) => name.toLowerCase().includes(typed));
  return (
    <div className="mt-4">
      <ScannerSearch id="practice-search" value={query} onChange={setQuery} />
      {found.length > 0 && (
        <ScannerMatches>
          {found.map((name) => (
            <li key={name} className="border-b theme-border last:border-b-0">
              <button
                type="button"
                // Only the person they were asked for, so the lesson ends on the right name.
                disabled={name !== "Tunde Bello"}
                onClick={() => {
                  playFeedback("check-in");
                  onDone();
                }}
                className="flex min-h-16 w-full items-center justify-between gap-4 px-4 py-3 text-left font-mono text-foreground"
              >
                <span className="text-sm">{name}</span>
                <span className="text-xs">let in →</span>
              </button>
            </li>
          ))}
        </ScannerMatches>
      )}
    </div>
  );
}

function SpotRepeat({ done, onDone }: LessonProps) {
  return (
    <>
      <PretendCamera
        used={done}
        onCode={() => {
          playFeedback("refused");
          onDone();
        }}
      />
      <ScannerSlot>
        {done && (
          <ScannerResult
            tone="attention"
            label="already checked in"
            title="Ada Obi"
            detail="Came in at 22:14"
          />
        )}
      </ScannerSlot>
    </>
  );
}

function TakeBack({ done, onDone }: LessonProps) {
  return (
    <ScannerSlot>
      {!done && (
        <ScannerResult
          tone="positive"
          label="checked in"
          title="Zara Cole"
          action={<ScannerUndo onUndo={onDone} />}
        />
      )}
    </ScannerSlot>
  );
}

function GiveOne({ done, onDone }: LessonProps) {
  return (
    <>
      <PretendCamera
        used={done}
        onCode={() => {
          playFeedback("check-in");
          onDone();
        }}
      />
      <ScannerSlot>
        {done && <ScannerResult tone="positive" label="given" title="Ada Obi" detail="None left" />}
      </ScannerSlot>
    </>
  );
}

function SpotSpent({ done, onDone }: LessonProps) {
  return (
    <>
      <PretendCamera
        used={done}
        onCode={() => {
          playFeedback("refused");
          onDone();
        }}
      />
      <ScannerSlot>
        {done && (
          <ScannerResult
            tone="attention"
            label="none left"
            title="Ada Obi"
            detail="Last one at 22:14"
          />
        )}
      </ScannerSlot>
    </>
  );
}

const LESSONS: Record<Station, Lesson[]> = {
  door: [
    {
      title: "Scan a code",
      ask: "Someone's holding up their ticket. Tap to scan it.",
      learnt: "Green means they're in. One scan lets in one person.",
      Try: ScanOne,
    },
    {
      title: "Let in a +1",
      ask: "Ada brought Kemi, whose phone is dead. Let Kemi in too.",
      learnt: "No second scan needed. Only do it if they're standing there.",
      Try: LetInCompanion,
    },
    {
      title: "Find a name",
      ask: "Tunde can't find their ticket. Type their name, then tap it.",
      learnt: "Exactly the same as a scan.",
      Try: FindByName,
    },
    {
      title: "Spot a repeat",
      ask: "Someone else is showing a ticket. Scan it.",
      learnt: "Orange means that ticket is already in. Stop and ask someone.",
      Try: SpotRepeat,
    },
    {
      title: "Undo a tap",
      ask: "You let in Zara by mistake. Take it back.",
      learnt: "Gone. Zara can still come in later.",
      Try: TakeBack,
    },
  ],
  checkpoint: [
    {
      title: "Give one out",
      ask: "Someone's holding up their ticket. Tap to scan it.",
      learnt: "Green means hand it over.",
      Try: GiveOne,
    },
    {
      title: "Spot a repeat",
      ask: "They're back for another. Scan it.",
      learnt: "Orange means they've had theirs.",
      Try: SpotSpent,
    },
    {
      title: "Undo a tap",
      ask: "You scanned Zara by mistake. Take it back.",
      learnt: "Gone. Zara still has theirs.",
      Try: TakeBack,
    },
  ],
};

export function ScannerPractice({ station, onClose }: { station: Station; onClose: () => void }) {
  const lessons = LESSONS[station];
  const [step, setStep] = useState(0);
  const [done, setDone] = useState(false);
  const lesson = lessons[step];
  const finished = !lesson;

  const go = (next: number) => {
    setStep(next);
    setDone(false);
    window.scrollTo({ top: 0 });
  };

  return (
    <div className="min-h-dvh bg-background" onPointerDown={primeFeedback}>
      <main id="main" className="mx-auto max-w-lg px-5 pb-16 pt-6 sm:px-6 sm:pt-10">
        <ScannerHeader
          title={finished ? "You're ready" : lesson.title}
          eventTitle="practice"
          status={finished ? "Nobody real was let in." : `${step + 1} of ${lessons.length}`}
          action={
            finished ? null : (
              <button
                type="button"
                onClick={onClose}
                className="min-h-11 shrink-0 px-1 font-mono text-xs text-foreground underline underline-offset-4"
              >
                exit
              </button>
            )
          }
        />

        {finished ? (
          <ul className="mt-6 space-y-4 font-mono text-sm leading-relaxed text-foreground">
            <li>Camera gone dark? It&apos;s saving battery. Tap it.</li>
            <li>No signal? Keep going. It catches up by itself.</li>
            <li>Forgot something? Tap the ? at the top.</li>
          </ul>
        ) : (
          <>
            <p
              aria-live="polite"
              className="mt-5 min-h-11 font-mono text-sm leading-relaxed text-foreground"
            >
              {done ? lesson.learnt : lesson.ask}
            </p>
            <lesson.Try key={step} done={done} onDone={() => setDone(true)} />
          </>
        )}

        <div className="mt-6 flex items-center gap-2">
          {step > 0 && (
            <button
              type="button"
              onClick={() => go(finished ? 0 : step - 1)}
              className="min-h-12 shrink-0 rounded-lg border theme-border-strong px-4 font-mono text-sm text-foreground"
            >
              {finished ? "again" : "back"}
            </button>
          )}
          <button
            type="button"
            onClick={() => (finished ? onClose() : go(step + 1))}
            className={`min-h-12 flex-1 rounded-lg px-4 font-mono text-sm ${
              done || finished
                ? "bg-foreground text-background"
                : "border theme-border-strong text-foreground"
            }`}
          >
            {finished ? "start scanning" : done ? "next" : "skip"}
          </button>
        </div>
      </main>
    </div>
  );
}
