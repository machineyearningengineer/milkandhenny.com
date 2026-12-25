import { GameFrame, GameFrameHeader } from "@/features/things/shared/GameFrame";
import { removeStorageKeys } from "../shared/game-storage.client";
import { useCallback, useEffect, useRef, useState } from "react";
import { TextMorph } from "torph/react";
import { useWebHaptics } from "web-haptics/react";
import { playGameSound, primeGameAudio } from "../shared/game-sound.client";
import { RemoteConnectionBadge, PairedGameHostPanel } from "../remote/PairedGameHostPanel";
import { PairedGamePlayerReady } from "../remote/PairedGamePlayerReady";
import { usePairedGameRoom } from "../remote/usePairedGameRoom";
import type {
  RemoteCommand,
  RemoteGameSnapshot,
  RemotePlayerSession,
  RemoteSpellingSetup,
} from "../remote/types";

import { EndGameDialog } from "../shared/EndGameDialog";
import { useFullscreen } from "../shared/useFullscreen";
import { useTiltControl } from "../shared/useTiltControl";
import { customSpellingDeckAsDeck, type CustomSpellingDeck } from "../spelling/customDecks";
import { SPELLING_DECKS, shuffledWords, type SpellingDeck } from "../spelling/decks";
import { cancelLocalSpeech, getLocalVoices, speakWord } from "../spelling/localSpeech";
import { SpellingDeckBuilder } from "../spelling/SpellingDeckBuilder";
import { SpellingPlayArea } from "./SpellingPlayArea";
import { SpellingResults, type SpellingResult } from "./SpellingResults";
import { SpellingSetup } from "./SpellingSetup";
import { useCustomSpellingDecks } from "../spelling/useCustomSpellingDecks";
import { useLocalSpellingAssistant } from "./useLocalSpellingAssistant";
import { rememberSpellingWords, selectSpellingRoundWords } from "../spelling/wordRotation.client";
import {
  activeWord,
  feedbackDurationMs,
  remainingWordMs,
  type AloudDecision,
  type AloudEvaluationReason,
  type AloudWordState,
} from "./aloud-word-state";
import { useUpdateReloadSafety } from "@/features/offline/update-safety.client";
import { useWakeLock } from "@/hooks/useWakeLock";
import { useGamePreferences } from "../shared/useGamePreferences";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { useGameScreenHistory } from "../shared/useGameScreenHistory";
import { useSafeGameNavigation } from "../shared/useSafeGameNavigation";

type Phase = "setup" | "builder" | "countdown" | "playing" | "results";
const ROUND_STORAGE_KEY = "spelling-bee:active-round:v1";
const JUDGE_DECISION_GRACE_MS = 1_000;
const FINAL_SYNC_BUDGET_MS = 120;

const SPELLING_DEFAULTS = {
  positionLock: false,
  tiltEnabled: true,
  voiceURI: "",
  timerSeconds: 30,
  roundTotal: 5,
  autoSpeak: true,
  soundEnabled: true,
};

export function SpellingBeeApp({ remoteSession }: { remoteSession?: RemotePlayerSession } = {}) {
  const fullscreen = useFullscreen();
  return (
    <div ref={fullscreen.targetRef} className="things-game-fullscreen">
      <SpellingBeeExperience remoteSession={remoteSession} />
    </div>
  );
}

function SpellingBeeExperience({ remoteSession }: { remoteSession?: RemotePlayerSession }) {
  const roundStorageKey = remoteSession
    ? `${ROUND_STORAGE_KEY}:${remoteSession.roomId}`
    : ROUND_STORAGE_KEY;
  const joinedSetup = remoteSession?.setup.game === "spelling-bee" ? remoteSession.setup : null;
  const joinedDeck: SpellingDeck | null = joinedSetup
    ? {
        id: `remote-${remoteSession?.roomId ?? "player"}`,
        name: joinedSetup.deck.name,
        description: "Prepared by your judge.",
        symbol: "↗",
        words: joinedSetup.deck.words,
      }
    : null;
  const [phase, setPhase] = useState<Phase>("setup");
  useSafeGameNavigation(phase === "setup" || phase === "builder" || phase === "results");
  useUpdateReloadSafety("spelling-bee-round", phase === "setup" || phase === "results");
  useWakeLock(phase === "playing" || phase === "countdown");
  const [deckId, setDeckId] = useState(joinedDeck?.id ?? SPELLING_DECKS[0].id);
  const [words, setWords] = useState(() =>
    shuffledWords(joinedDeck?.words ?? SPELLING_DECKS[0].words),
  );
  const [wordIndex, setWordIndex] = useState(0);
  // A restored word must accept a fresh judgement without accepting duplicate commands.
  const [itemAttempt, setItemAttempt] = useState(0);
  const [countdown, setCountdown] = useState(3);
  const [timerSeconds, setTimerSeconds] = useState(joinedSetup?.timerSeconds ?? 30);
  const [roundTotal, setRoundTotal] = useState(joinedSetup?.roundWordCount ?? 5);
  const [seconds, setSeconds] = useState<number | null>(joinedSetup?.timerSeconds ?? 30);
  const [results, setResults] = useState<SpellingResult[]>([]);
  const [feedback, setFeedback] = useState<AloudDecision | null>(null);
  const [wordState, setWordState] = useState<AloudWordState>({ status: "idle" });
  const [autoSpeak, setAutoSpeak] = useState(joinedSetup?.autoSpeak ?? true);
  const [tiltEnabled, setTiltEnabled] = useState(SPELLING_DEFAULTS.tiltEnabled);
  const [positionLock, setPositionLock] = useState(SPELLING_DEFAULTS.positionLock);
  const [voiceURI, setVoiceURI] = useState(SPELLING_DEFAULTS.voiceURI);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const {
    preferences,
    loaded: preferencesReady,
    set: setPreference,
  } = useGamePreferences("spelling-bee", SPELLING_DEFAULTS);
  const [remoteExclusive, setRemoteExclusive] = useState(Boolean(remoteSession));
  const [endConfirmationOpen, setEndConfirmationOpen] = useState(false);
  const [editingDeck, setEditingDeck] = useState<CustomSpellingDeck | null>(null);
  const processing = useRef(false);
  const transitionTimeout = useRef<number | null>(null);
  const wordStateRef = useRef(wordState);
  const restoredRound = useRef(false);
  const restoredWordPaused = useRef(false);
  const motionPaused = useRef(false);
  const replayGeneration = useRef(0);
  const replayRemainingMs = useRef<number | undefined>(undefined);
  const replayRound = useRef<() => void>(() => undefined);
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);
  const haptics = useWebHaptics();
  const {
    status: assistantStatus,
    backend: assistantBackend,
    browserAvailability: browserSpeechAvailability,
    progress: assistantProgress,
    inputLevel: assistantInputLevel,
    match: assistantMatch,
    message: assistantMessage,
    downloadEstimate,
    enable: enableAssistant,
    disable: disableAssistant,
    start: startAssistant,
    stop: stopAssistant,
    retry: retryAssistant,
  } = useLocalSpellingAssistant();
  const transcript = assistantMatch.letters;
  const { customDecks, saveDeck, deleteDeck } = useCustomSpellingDecks();
  const allDecks = joinedDeck
    ? [joinedDeck]
    : [...SPELLING_DECKS, ...customDecks.map(customSpellingDeckAsDeck)];
  const selectedDeck = allDecks.find(({ id }) => id === deckId) ?? SPELLING_DECKS[0];
  const item = words[wordIndex] ?? selectedDeck.words[0];
  const score = results.filter(({ decision }) => decision === "correct").length;
  const presenting = wordState.status === "presenting";
  const paused = wordState.status === "paused";
  const evaluating = wordState.status === "local-evaluation";
  const evaluationReason = evaluating ? wordState.reason : null;
  useEffect(() => {
    wordStateRef.current = wordState;
  }, [wordState]);

  // Seeds from what this device remembers, the moment storage has actually been read. Doing it on
  // mount would seed from the defaults, which is the bug that looks like "it never remembers".
  useEffect(() => {
    if (!preferencesReady || preferencesLoaded) return;
    setTiltEnabled(preferences.tiltEnabled);
    setPositionLock(preferences.positionLock);
    setVoiceURI(preferences.voiceURI);
    // A joined game brings its own setup; only fall back to this device for a fresh one.
    if (!joinedSetup) {
      setTimerSeconds(preferences.timerSeconds);
      setRoundTotal(preferences.roundTotal);
      setAutoSpeak(preferences.autoSpeak);
    }
    setSoundEnabled(preferences.soundEnabled);
    setPreferencesLoaded(true);
  }, [joinedSetup, preferences, preferencesLoaded, preferencesReady]);

  useEffect(() => {
    const refreshVoices = () => setVoices(getLocalVoices());
    refreshVoices();
    if (!("speechSynthesis" in window)) return;
    speechSynthesis.addEventListener("voiceschanged", refreshVoices);
    return () => speechSynthesis.removeEventListener("voiceschanged", refreshVoices);
  }, []);

  useEffect(() => {
    if (!preferencesLoaded) return;
    setPreference("positionLock", positionLock);
    setPreference("tiltEnabled", tiltEnabled);
    setPreference("voiceURI", voiceURI);
    setPreference("timerSeconds", timerSeconds);
    setPreference("roundTotal", roundTotal);
    setPreference("autoSpeak", autoSpeak);
    setPreference("soundEnabled", soundEnabled);
  }, [
    autoSpeak,
    positionLock,
    preferencesLoaded,
    roundTotal,
    setPreference,
    soundEnabled,
    tiltEnabled,
    timerSeconds,
    voiceURI,
  ]);

  const clearTransition = useCallback(() => {
    if (transitionTimeout.current === null) return;
    window.clearTimeout(transitionTimeout.current);
    transitionTimeout.current = null;
  }, []);

  const replayWord = useCallback(
    (slowLevel?: number) => {
      if (phase !== "playing") return;
      const generation = replayGeneration.current + 1;
      replayGeneration.current = generation;
      const remainingMs =
        replayRemainingMs.current ??
        remainingWordMs(wordStateRef.current) ??
        (seconds === null ? undefined : seconds * 1_000);
      replayRemainingMs.current = remainingMs;
      stopAssistant();
      setWordState({ status: "presenting" });
      void speakWord(item, { slowLevel, voiceURI }).finally(() => {
        if (replayGeneration.current !== generation) return;
        replayRemainingMs.current = undefined;
        setWordState((current) =>
          current.status === "presenting"
            ? activeWord(remainingMs === undefined ? timerSeconds : remainingMs / 1_000)
            : current,
        );
      });
    },
    [item, phase, seconds, stopAssistant, timerSeconds, voiceURI],
  );

  const completeWord = useCallback(
    (decision: AloudDecision) => {
      const decisionState =
        wordState.status === "active" ||
        wordState.status === "local-evaluation" ||
        wordState.status === "remote-grace";
      if (phase !== "playing" || processing.current || !decisionState) return;
      processing.current = true;
      stopAssistant();
      setWordState({ status: "feedback", decision });
      setFeedback(decision);
      setResults((current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          wordId: item.id,
          word: item.word,
          decision,
          transcript: transcript || undefined,
        },
      ]);
      playGameSound(decision === "correct" ? "correct" : "pass", soundEnabled);
      void haptics.trigger(decision === "correct" ? "success" : "nudge");
      transitionTimeout.current = window.setTimeout(() => {
        if (wordIndex + 1 >= words.length) {
          cancelLocalSpeech();
          setPhase("results");
        } else {
          setWordIndex((current) => current + 1);
        }
        setFeedback(null);
        setWordState({ status: "idle" });
        processing.current = false;
        transitionTimeout.current = null;
      }, feedbackDurationMs(decision));
    },
    [
      haptics,
      item.id,
      item.word,
      phase,
      soundEnabled,
      stopAssistant,
      transcript,
      wordIndex,
      wordState.status,
      words.length,
    ],
  );

  const undoDecision = useCallback(() => {
    if (phase !== "playing" || results.length === 0) return;
    setItemAttempt((attempt) => attempt + 1);
    const wordAlreadyAdvanced = transitionTimeout.current === null;
    clearTransition();
    setResults((current) => current.slice(0, -1));
    if (wordAlreadyAdvanced) setWordIndex((current) => Math.max(0, current - 1));
    setFeedback(null);
    setWordState({ status: "idle" });
    processing.current = false;
  }, [clearTransition, phase, results.length]);

  const handleRemoteCommand = useCallback(
    (command: RemoteCommand) => {
      if (command.type === "play_again") return replayRound.current();
      if (command.type === "correct") return completeWord("correct");
      if (command.type === "incorrect") return completeWord("incorrect");
      if (command.type === "skip") return completeWord("skipped");
      if (command.type === "pass") return completeWord("skipped");
      if (command.type === "pause")
        return setWordState((current) => ({
          status: "paused",
          remainingMs: remainingWordMs(current),
        }));
      if (command.type === "resume") {
        setWordState((current) =>
          activeWord(
            current.status === "paused" && current.remainingMs !== undefined
              ? current.remainingMs / 1_000
              : timerSeconds,
          ),
        );
        return;
      }
      if (command.type === "undo") return undoDecision();
      if (command.type !== "amend") return;
      const decision = command.decision === "pass" ? "skipped" : command.decision;
      setResults((current) =>
        current.map((result) =>
          result.id === command.resultId ? { ...result, decision } : result,
        ),
      );
    },
    [completeWord, timerSeconds, undoDecision],
  );

  const {
    status: motionStatus,
    pauseReason: motionPauseReason,
    requestAccess,
    calibrate,
    clearOrientationLock,
  } = useTiltControl(
    tiltEnabled &&
      phase === "playing" &&
      !feedback &&
      wordState.status === "active" &&
      !remoteExclusive,
    (decision) => completeWord(decision === "correct" ? "correct" : "incorrect"),
    positionLock,
  );

  useEffect(() => {
    if (phase !== "playing" || !tiltEnabled || remoteExclusive) {
      motionPaused.current = false;
      return;
    }
    if (motionPauseReason) {
      if (wordState.status !== "active") return;
      motionPaused.current = true;
      setWordState({ status: "paused", remainingMs: remainingWordMs(wordState) });
      return;
    }
    if (!motionPaused.current || wordState.status !== "paused") return;
    motionPaused.current = false;
    setWordState(
      activeWord(
        wordState.remainingMs !== undefined ? wordState.remainingMs / 1_000 : timerSeconds,
      ),
    );
  }, [motionPauseReason, phase, remoteExclusive, tiltEnabled, timerSeconds, wordState]);

  const remoteSnapshot: RemoteGameSnapshot = {
    game: "spelling-bee",
    phase: phase === "builder" ? "setup" : phase,
    deckName: selectedDeck.name,
    currentLabel: phase === "playing" ? item.word : null,
    currentDefinition: phase === "playing" ? item.definition : undefined,
    currentPartOfSpeech: phase === "playing" ? item.partOfSpeech : undefined,
    nextLabel: phase === "playing" ? (words[wordIndex + 1]?.word ?? null) : null,
    secondsRemaining: phase === "playing" ? seconds : null,
    decisionClosesAt:
      wordState.status === "active"
        ? wordState.decisionClosesAt
        : wordState.status === "remote-grace"
          ? wordState.decisionClosesAt
          : undefined,
    decisionGraceEndsAt:
      wordState.status === "active" && wordState.decisionClosesAt
        ? wordState.decisionClosesAt + JUDGE_DECISION_GRACE_MS
        : wordState.status === "remote-grace"
          ? wordState.graceEndsAt
          : undefined,
    paused,
    transitioning: feedback !== null || presenting,
    pauseReason:
      wordState.status === "remote-grace"
        ? "checking final decisions"
        : evaluationReason === "time-up"
          ? "time is up"
          : evaluationReason === "possibly-complete" ||
              (wordState.status === "active" && wordState.assistantSignal)
            ? "possibly complete"
            : paused
              ? "paused"
              : undefined,
    score,
    results: results.map((result) => ({
      id: result.id,
      label: result.word,
      decision: result.decision,
    })),
    transcript: transcript || undefined,
    itemKey: phase === "playing" ? `${itemAttempt}:${wordIndex}:${item.id}` : undefined,
    updatedAt: Date.now(),
  };
  const remoteSetup: RemoteSpellingSetup = {
    game: "spelling-bee",
    deck: { name: selectedDeck.name, words: selectedDeck.words.map((word) => ({ ...word })) },
    timerSeconds,
    roundWordCount: Math.min(roundTotal, selectedDeck.words.length),
    autoSpeak,
  };
  const remote = usePairedGameRoom(
    "spelling-bee",
    remoteSetup,
    remoteSnapshot,
    handleRemoteCommand,
    remoteSession,
  );
  const remoteSyncNow = remote.syncNow;

  useEffect(() => {
    try {
      const stored: unknown = JSON.parse(sessionStorage.getItem(roundStorageKey) ?? "null");
      if (!stored || typeof stored !== "object") return;
      const value = stored as {
        phase?: Phase;
        deckId?: string;
        words?: unknown;
        wordIndex?: number;
        seconds?: number | null;
        results?: unknown;
        timerSeconds?: number;
        roundTotal?: number;
        savedAt?: number;
        decisionClosesAt?: number;
        remoteExclusive?: boolean;
      };
      if (!value.savedAt || Date.now() - value.savedAt > 2 * 60 * 60 * 1000) {
        removeStorageKeys(sessionStorage, [roundStorageKey]);
        return;
      }
      if (
        !Array.isArray(value.words) ||
        value.words.length === 0 ||
        !value.words.every(
          (entry) =>
            entry &&
            typeof entry === "object" &&
            typeof (entry as { word?: unknown }).word === "string",
        )
      ) {
        removeStorageKeys(sessionStorage, [roundStorageKey]);
        return;
      }
      if (!Array.isArray(value.results)) {
        removeStorageKeys(sessionStorage, [roundStorageKey]);
        return;
      }
      const restoredResults = value.results.filter((result): result is SpellingResult => {
        if (!result || typeof result !== "object") return false;
        const entry = result as Partial<SpellingResult>;
        return (
          typeof entry.id === "string" &&
          typeof entry.wordId === "string" &&
          typeof entry.word === "string" &&
          (entry.decision === "correct" ||
            entry.decision === "incorrect" ||
            entry.decision === "skipped" ||
            entry.decision === "timed_out")
        );
      });
      if (value.phase !== "playing" && value.phase !== "countdown" && value.phase !== "results") {
        removeStorageKeys(sessionStorage, [roundStorageKey]);
        return;
      }
      setDeckId(typeof value.deckId === "string" ? value.deckId : SPELLING_DECKS[0].id);
      setWords(value.words as typeof words);
      setWordIndex(
        typeof value.wordIndex === "number"
          ? Math.max(0, Math.min(value.wordIndex, value.words.length - 1))
          : 0,
      );
      setSeconds(typeof value.seconds === "number" ? Math.max(0, value.seconds) : null);
      setTimerSeconds(typeof value.timerSeconds === "number" ? value.timerSeconds : 30);
      setRoundTotal(
        typeof value.roundTotal === "number"
          ? Math.max(1, Math.min(value.words.length, value.roundTotal))
          : value.words.length,
      );
      setResults(restoredResults);
      if (typeof value.remoteExclusive === "boolean") setRemoteExclusive(value.remoteExclusive);
      setPhase(value.phase === "countdown" ? "playing" : value.phase);
      if (value.phase !== "results") {
        restoredWordPaused.current = true;
        setWordState({
          status: "paused",
          remainingMs:
            typeof value.decisionClosesAt === "number"
              ? Math.max(0, value.decisionClosesAt - Date.now())
              : typeof value.seconds === "number"
                ? value.seconds * 1_000
                : undefined,
        });
      }
      restoredRound.current = true;
    } catch {
      removeStorageKeys(sessionStorage, [roundStorageKey]);
    }
  }, [roundStorageKey]);

  useEffect(() => {
    if (phase === "setup" || phase === "builder") {
      if (restoredRound.current) removeStorageKeys(sessionStorage, [roundStorageKey]);
      return;
    }
    sessionStorage.setItem(
      roundStorageKey,
      JSON.stringify({
        phase,
        deckId,
        words,
        wordIndex,
        seconds,
        results,
        timerSeconds,
        roundTotal,
        remoteExclusive,
        decisionClosesAt: wordState.status === "active" ? wordState.decisionClosesAt : undefined,
        savedAt: Date.now(),
      }),
    );
    restoredRound.current = true;
  }, [
    deckId,
    phase,
    remoteExclusive,
    results,
    roundStorageKey,
    roundTotal,
    seconds,
    timerSeconds,
    wordIndex,
    wordState,
    words,
  ]);

  const startRound = useCallback(
    async (deck: SpellingDeck = selectedDeck) => {
      primeGameAudio();
      stopAssistant();
      cancelLocalSpeech();
      const selectedWords = selectSpellingRoundWords(
        deck.id,
        deck.words,
        Math.min(roundTotal, deck.words.length),
      );
      rememberSpellingWords(
        deck.id,
        selectedWords.map(({ id }) => id),
        deck.words.length,
      );
      setWords(selectedWords);
      setWordIndex(0);
      setResults([]);
      setFeedback(null);
      setWordState({ status: "idle" });
      setCountdown(3);
      setSeconds(timerSeconds || null);
      processing.current = false;
      clearTransition();
      if (tiltEnabled) await requestAccess();
      void haptics.trigger("medium");
      setPhase("countdown");
    },
    [
      clearTransition,
      haptics,
      requestAccess,
      roundTotal,
      selectedDeck,
      stopAssistant,
      tiltEnabled,
      timerSeconds,
    ],
  );
  useEffect(() => {
    replayRound.current = () => void startRound();
  }, [startRound]);

  const endRound = useCallback(
    (confirmFirst = true) => {
      if (confirmFirst) {
        setEndConfirmationOpen(true);
        return;
      }
      setEndConfirmationOpen(false);
      clearTransition();
      clearOrientationLock();
      replayGeneration.current += 1;
      replayRemainingMs.current = undefined;
      cancelLocalSpeech();
      stopAssistant();
      processing.current = false;
      setFeedback(null);
      setResults([]);
      setWordState({ status: "idle" });
      removeStorageKeys(sessionStorage, [roundStorageKey]);
      restoredRound.current = false;
      setPhase("setup");
    },
    [clearOrientationLock, clearTransition, roundStorageKey, stopAssistant],
  );

  useGameScreenHistory({
    active: phase !== "setup",
    screen: "round",
    onBack: () => endRound(false),
  });

  useEffect(() => {
    if (phase !== "countdown") return;
    const timeout = window.setTimeout(() => {
      playGameSound("tick", soundEnabled);
      if (countdown <= 1) {
        if (tiltEnabled) calibrate();
        setPhase("playing");
      } else setCountdown((current) => current - 1);
    }, 850);
    return () => window.clearTimeout(timeout);
  }, [calibrate, countdown, phase, soundEnabled, tiltEnabled]);

  useEffect(() => {
    if (phase !== "playing") return;
    if (restoredWordPaused.current) {
      restoredWordPaused.current = false;
      return;
    }
    setSeconds(timerSeconds || null);
    if (!autoSpeak) {
      setWordState(activeWord(timerSeconds));
      return;
    }
    let active = true;
    const generation = replayGeneration.current + 1;
    replayGeneration.current = generation;
    replayRemainingMs.current = undefined;
    setWordState({ status: "presenting" });
    void speakWord(item, { voiceURI }).finally(() => {
      if (active && replayGeneration.current === generation) setWordState(activeWord(timerSeconds));
    });
    return () => {
      active = false;
      cancelLocalSpeech();
    };
  }, [autoSpeak, item, phase, timerSeconds, voiceURI]);

  useEffect(() => {
    if (!paused) return;
    cancelLocalSpeech();
  }, [paused]);

  // The microphone is only on while the word is being spelled, not while paused or being judged.
  useEffect(() => {
    if (wordState.status !== "active") stopAssistant();
  }, [stopAssistant, wordState.status]);

  useEffect(() => {
    if (
      phase !== "playing" ||
      wordState.status !== "active" ||
      feedback ||
      assistantStatus !== "ready"
    )
      return;
    void startAssistant(item.word);
  }, [assistantStatus, feedback, item.word, phase, startAssistant, wordState.status]);

  useEffect(() => {
    if (
      phase !== "playing" ||
      !assistantMatch.complete ||
      wordState.status !== "active" ||
      wordState.assistantSignal
    )
      return;
    stopAssistant();
    if (remoteExclusive && remote.room)
      setWordState((current) =>
        current.status === "active" ? { ...current, assistantSignal: true } : current,
      );
    else
      setWordState({
        status: "local-evaluation",
        reason: "possibly-complete",
        remainingMs: remainingWordMs(wordState),
      });
    void haptics.trigger("selection");
  }, [
    assistantMatch.complete,
    haptics,
    phase,
    remote.room,
    remoteExclusive,
    stopAssistant,
    wordState,
  ]);

  useEffect(() => {
    if (
      phase !== "playing" ||
      wordState.status !== "active" ||
      wordState.decisionClosesAt === undefined
    )
      return;
    const update = () => {
      const remaining = Math.max(0, wordState.decisionClosesAt! - Date.now());
      setSeconds(Math.ceil(remaining / 1_000));
      if (remaining > 0) return;
      playGameSound("end", soundEnabled);
      void haptics.trigger("heavy");
      if (remoteExclusive && remote.room)
        setWordState({
          status: "remote-grace",
          decisionClosesAt: wordState.decisionClosesAt!,
          graceEndsAt: wordState.decisionClosesAt! + JUDGE_DECISION_GRACE_MS,
        });
      else setWordState({ status: "local-evaluation", reason: "time-up", remainingMs: 0 });
    };
    update();
    const interval = window.setInterval(update, 100);
    return () => window.clearInterval(interval);
  }, [haptics, phase, remote.room, remoteExclusive, soundEnabled, wordState]);

  useEffect(() => {
    if (phase !== "playing" || wordState.status !== "remote-grace") return;
    if (!remoteExclusive || !remote.room) {
      setWordState({ status: "local-evaluation", reason: "time-up", remainingMs: 0 });
      return;
    }
    let active = true;
    const timeout = window.setTimeout(
      () => {
        const transportBudget = new Promise<void>((resolve) =>
          window.setTimeout(resolve, FINAL_SYNC_BUDGET_MS),
        );
        void Promise.race([remoteSyncNow(), transportBudget]).then(() => {
          const latest = wordStateRef.current;
          if (
            active &&
            !processing.current &&
            latest.status === "remote-grace" &&
            latest.graceEndsAt === wordState.graceEndsAt
          )
            completeWord("timed_out");
        });
      },
      Math.max(0, wordState.graceEndsAt - Date.now()),
    );
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [completeWord, phase, remote.room, remoteExclusive, remoteSyncNow, wordState]);

  useEffect(
    () => () => {
      clearTransition();
      cancelLocalSpeech();
    },
    [clearTransition],
  );

  if (phase === "builder")
    return (
      <SpellingDeckBuilder
        deck={editingDeck}
        onCancel={() => setPhase("setup")}
        onDelete={(deck) => {
          deleteDeck(deck.id);
          setDeckId(SPELLING_DECKS[0].id);
          setPhase("setup");
        }}
        onSave={(deck) => {
          saveDeck(deck);
          setDeckId(deck.id);
          setRoundTotal((current) => Math.min(current, deck.words.length));
          setEditingDeck(deck);
          void startRound(customSpellingDeckAsDeck(deck));
        }}
      />
    );

  if (phase === "countdown")
    return (
      <GameFrame tone="amber">
        <GameFrameHeader className="p-5 text-black">
          <button
            type="button"
            onClick={() => setEndConfirmationOpen(true)}
            className="min-h-11 font-mono text-xs opacity-60"
          >
            ← cancel round
          </button>
        </GameFrameHeader>
        <main
          id="main"
          className="flex flex-1 flex-col items-center justify-center text-center text-black"
        >
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-black/55">
            get ready to spell
          </p>
          <TextMorph as="h1" className="mt-2 font-serif text-[8rem] font-semibold leading-none">
            {String(countdown)}
          </TextMorph>
          <p className="mt-8 max-w-xs px-6 font-serif text-xl text-black/70">
            Listen for the word.
          </p>
        </main>
        {endConfirmationOpen ? (
          <EndGameDialog
            tone="light"
            eyebrow="cancel round"
            title="Cancel this round?"
            description="The round will return to setup before play begins."
            cancelLabel="keep counting"
            confirmLabel="cancel round"
            onCancel={() => setEndConfirmationOpen(false)}
            onConfirm={() => endRound(false)}
          />
        ) : null}
      </GameFrame>
    );

  if (phase === "playing")
    return (
      <div className="relative">
        <SpellingPlayArea
          item={item}
          seconds={seconds}
          score={score}
          paused={paused}
          pauseReason={motionPaused.current ? motionPauseReason : null}
          tiltEnabled={tiltEnabled && !remoteExclusive}
          presenting={presenting}
          awaitingRemoteDecision={wordState.status === "remote-grace"}
          controlsLocked={remoteExclusive && remote.room !== null}
          feedback={feedback}
          transcript={transcript}
          matchedCount={assistantMatch.matchedCount}
          mismatchAt={assistantMatch.mismatchAt}
          listening={assistantStatus === "listening"}
          followingEnabled={assistantBackend !== null}
          followingError={assistantStatus === "error" ? assistantMessage : null}
          followingStatus={assistantStatus}
          inputLevel={assistantInputLevel}
          remoteBadge={<RemoteConnectionBadge connected={remote.judgeConnected} />}
          onReplay={replayWord}
          onRetryFollowing={retryAssistant}
          onPause={() =>
            setWordState((current) => ({ status: "paused", remainingMs: remainingWordMs(current) }))
          }
          onResume={() =>
            setWordState((current) =>
              activeWord(
                current.status === "paused" && current.remainingMs !== undefined
                  ? current.remainingMs / 1_000
                  : timerSeconds,
              ),
            )
          }
          onEnd={() => endRound()}
          onDecision={completeWord}
        />
        {evaluating && !(remoteExclusive && remote.room) ? (
          <EvaluationModal
            word={item.word}
            transcript={transcript}
            reason={wordState.status === "local-evaluation" ? wordState.reason : "time-up"}
            onCorrect={() => completeWord("correct")}
            onIncorrect={() => completeWord("incorrect")}
            onMoreTime={() => {
              const extraSeconds = timerSeconds || 15;
              setSeconds(extraSeconds);
              setWordState(activeWord(extraSeconds));
            }}
            onReplay={() => void speakWord(item, { voiceURI })}
            onEnd={() => endRound()}
          />
        ) : null}
        {endConfirmationOpen ? (
          <EndGameDialog
            tone="light"
            eyebrow="end round"
            title="Leave this game?"
            description="Your words from this round will be cleared."
            confirmLabel="end round"
            onCancel={() => setEndConfirmationOpen(false)}
            onConfirm={() => endRound(false)}
          />
        ) : null}
      </div>
    );

  if (phase === "results")
    return (
      <SpellingResults
        results={results}
        onBack={() => setPhase("setup")}
        onAgain={() => void startRound()}
        onAmend={(id, decision) =>
          setResults((current) =>
            current.map((result) => (result.id === id ? { ...result, decision } : result)),
          )
        }
      />
    );

  if (joinedDeck)
    return (
      <PairedGamePlayerReady
        gameName="Spelling Bee"
        deckName={joinedDeck.name}
        detail={timerSeconds ? `${timerSeconds} seconds per word.` : "No timer."}
        judgeConnected={remote.judgeConnected}
        onLeave={remote.closeRoom}
        onStart={() => void startRound(joinedDeck)}
      />
    );

  return (
    <SpellingSetup
      decks={allDecks}
      selectedDeckId={deckId}
      customDeckIds={new Set(customDecks.map(({ id }) => id))}
      timerSeconds={timerSeconds}
      roundTotal={Math.min(roundTotal, selectedDeck.words.length)}
      autoSpeak={autoSpeak}
      tiltEnabled={tiltEnabled}
      positionLock={positionLock}
      voiceURI={voiceURI}
      voices={voices}
      motionUnavailable={motionStatus === "unavailable"}
      soundEnabled={soundEnabled}
      assistantStatus={assistantStatus}
      assistantBackend={assistantBackend}
      browserSpeechAvailability={browserSpeechAvailability}
      assistantProgress={assistantProgress}
      assistantMessage={assistantMessage}
      downloadEstimate={downloadEstimate}
      remoteControls={
        <PairedGameHostPanel
          gameLabel="Spelling Bee"
          inviteUrl={remote.inviteUrl}
          roomId={remote.room?.roomId ?? null}
          connected={remote.judgeConnected}
          syncing={remote.syncing}
          message={remote.message}
          exclusive={remoteExclusive}
          onCreate={remote.createRoom}
          onCreatePlayerRoom={remote.createJudgeRoom}
          onClose={remote.closeRoom}
          onDisconnectJudge={remote.disconnectJudge}
          onMessage={remote.setMessage}
          onToggleExclusive={() => setRemoteExclusive((value) => !value)}
        />
      }
      onSelectDeck={(id) => {
        setDeckId(id);
        const deck = allDecks.find((candidate) => candidate.id === id);
        if (deck) setRoundTotal((current) => Math.min(current, deck.words.length));
      }}
      onRoundTotalChange={setRoundTotal}
      onTimerChange={setTimerSeconds}
      onToggleAutoSpeak={() => setAutoSpeak((value) => !value)}
      onToggleTilt={() => setTiltEnabled((value) => !value)}
      onTogglePositionLock={() => setPositionLock((value) => !value)}
      onVoiceChange={(nextVoiceURI) => {
        setVoiceURI(nextVoiceURI);
        const preview = selectedDeck.words[0];
        if (preview) void speakWord(preview, { voiceURI: nextVoiceURI });
      }}
      onToggleSound={() => setSoundEnabled((value) => !value)}
      onEnableAssistant={() => void enableAssistant()}
      onDisableAssistant={() => void disableAssistant()}
      onCreateDeck={() => {
        setEditingDeck(null);
        setPhase("builder");
      }}
      onEditDeck={(id) => {
        setEditingDeck(customDecks.find((deck) => deck.id === id) ?? null);
        setPhase("builder");
      }}
      onStart={() => void startRound()}
    />
  );
}

function EvaluationModal({
  word,
  transcript,
  reason,
  onCorrect,
  onIncorrect,
  onMoreTime,
  onReplay,
  onEnd,
}: {
  word: string;
  transcript: string;
  reason: AloudEvaluationReason;
  onCorrect: () => void;
  onIncorrect: () => void;
  onMoreTime: () => void;
  onReplay: () => void;
  onEnd: () => void;
}) {
  const dialogRef = useFocusTrap<HTMLDivElement>(true);
  // react-doctor-disable-next-line prefer-html-dialog -- the modal is intentionally non-dismissible and useFocusTrap contains focus
  return (
    <div
      ref={dialogRef}
      className="absolute inset-0 z-20 flex items-end justify-center bg-black/35 p-4 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="evaluation-title"
    >
      <div className="w-full max-w-md rounded-[2rem] bg-[var(--things-cream)] p-6 text-center text-black shadow-2xl">
        <p className="font-mono text-micro uppercase tracking-[0.18em] text-black/50">
          {reason === "time-up" ? "time is up" : "spelling may be complete"}
        </p>
        <h1 id="evaluation-title" className="mt-3 font-serif text-4xl font-semibold">
          Was “{word}” spelled correctly?
        </h1>
        {transcript ? (
          <p className="mt-3 font-mono text-sm text-black/55">heard · {transcript}</p>
        ) : (
          <p className="mt-3 font-serif text-base text-black/55">The judge makes the final call.</p>
        )}
        <div className="mt-6 grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={onIncorrect}
            className="min-h-14 rounded-full border border-black/20 font-mono text-sm"
          >
            not correct
          </button>
          <button
            type="button"
            onClick={onCorrect}
            className="min-h-14 rounded-full bg-black font-mono text-sm font-semibold text-white"
          >
            correct
          </button>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <button type="button" onClick={onReplay} className="min-h-11 font-mono text-xs">
            say it again
          </button>
          <button type="button" onClick={onMoreTime} className="min-h-11 font-mono text-xs">
            give more time
          </button>
        </div>
        <button
          type="button"
          onClick={onEnd}
          className="mt-2 min-h-11 font-mono text-xs text-black/55 underline underline-offset-4"
        >
          end round
        </button>
      </div>
    </div>
  );
}
