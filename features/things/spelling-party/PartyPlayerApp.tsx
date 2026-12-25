import { GameFrame } from "@/features/things/shared/GameFrame";
import { useGameNavigate } from "@/features/things/shared/useGameNavigate";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { exitRoom } from "../shared/room-exit.client";
import { GameNavigationLinks } from "../shared/GameNavigationLinks";
import { TextMorph } from "torph/react";
import { useWebHaptics } from "web-haptics/react";
import {
  applyPlayerActionFn,
  applyPresenterActionFn,
  closePartyRoomFn,
  joinPartyRoomFn,
} from "./party-room.functions";
import type {
  PartyClueKind,
  PartyPlayerAction,
  PartyPlayerCredentials,
  PartyPresenterAction,
} from "./types";
import { usePartyLiveSnapshot } from "./usePartyLiveSnapshot";
import { useGameSound } from "../shared/useGameSound";
import { useSynchronizedPartyStage } from "./useSynchronizedPartyStage";
import { PartyClosenessBoard } from "./PartyClosenessBoard";
import { PartyRoundCooldown } from "./PartyRoundCooldown";
import { partyBrowserKeys } from "./party-keys";
import { EndGameDialog } from "../shared/EndGameDialog";
import { GameActionDialog } from "../shared/GameActionDialog";
import {
  clearExpiredGameLocalStorage,
  readExpiringLocalValue,
  removeStorageKeys,
  removeStoragePrefix,
  writeExpiringLocalValue,
} from "../shared/game-storage.client";
import { useUpdateReloadSafety } from "@/features/offline/update-safety.client";
import { useSafeGameNavigation } from "../shared/useSafeGameNavigation";
import { useWakeLock } from "@/hooks/useWakeLock";
import { useActionDialog } from "@/hooks/useActionDialog";
import { playPartySpeech, unlockPartyAudio } from "./party-audio.client";
import { consumeLocationFragment } from "@/lib/client/url-fragment";
import { buildPartyPlayerInviteUrl, parsePartyPlayerFragment } from "./party-invite";
import { LobbyIntro, MultiplayerLobby } from "../shared/MultiplayerLobby";
import { useRememberedPlayerName } from "../shared/useRememberedPlayerName";
import { ThingsRoomHeader } from "../shared/RoomHeader";
import type { MultiplayerActionInput } from "../shared/multiplayer";
import { useReliableMultiplayerAction } from "../shared/useReliableMultiplayerAction";
import { RoomUnavailableState } from "../shared/RoomUnavailableState";
import { useRoomUnavailableRecovery } from "../shared/useRoomUnavailableRecovery";
import { useAutomaticRoomJoin } from "../shared/multiplayer-join.client";

function joinToken(roomId: string) {
  const key = partyBrowserKeys.invite(roomId);
  const fromHash = parsePartyPlayerFragment(consumeLocationFragment());
  if (fromHash) {
    sessionStorage.setItem(key, fromHash);
    return fromHash;
  }
  const current = sessionStorage.getItem(key);
  if (current) return current;
  return "";
}
function playerKey(roomId: string) {
  return partyBrowserKeys.playerSession(roomId);
}
function readPlayer(roomId: string): PartyPlayerCredentials | null {
  const current = readExpiringLocalValue<PartyPlayerCredentials>(playerKey(roomId));
  if (
    current?.roomId === roomId &&
    typeof current.playerId === "string" &&
    typeof current.playerToken === "string"
  )
    return current;
  return null;
}

export function PartyPlayerApp({ roomId }: { roomId: string }) {
  const [invite, setInvite] = useState("");
  const [credentials, setCredentials] = useState<PartyPlayerCredentials | null>(null);
  const [sessionReadyForRoom, setSessionReadyForRoom] = useState<string | null>(null);
  const { loaded: nameLoaded, name, setName, remember } = useRememberedPlayerName(32);
  const [joining, setJoining] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const joinId = useRef<string | null>(null);
  if (joinId.current === null) joinId.current = crypto.randomUUID();
  useEffect(() => {
    clearExpiredGameLocalStorage();
    setInvite(joinToken(roomId));
    setCredentials(readPlayer(roomId));
    setSessionReadyForRoom(roomId);
  }, [roomId]);
  const handleJoin = useCallback(async () => {
    if (!name.trim() || joining) return;
    setJoining(true);
    setMessage(null);
    try {
      const result = await joinPartyRoomFn({
        data: { roomId, joinToken: invite || undefined, name, joinId: joinId.current },
      });
      if (!result.ok) {
        setMessage(result.error);
        setJoining(false);
        setEditingName(true);
        return;
      }
      writeExpiringLocalValue(playerKey(roomId), result, result.expiresAt);
      remember(name);
      setCredentials(result);
    } catch {
      setMessage("Could not join. Check your connection and try again.");
      setJoining(false);
      setEditingName(true);
    }
  }, [invite, joining, name, remember, roomId]);

  const changeName = () => {
    if (joining) return;
    setEditingName(true);
    setMessage(null);
  };
  useAutomaticRoomJoin(
    sessionReadyForRoom === roomId && nameLoaded && Boolean(name.trim()),
    handleJoin,
  );
  if (credentials) return <PartyPlayerGame credentials={credentials} />;
  if (sessionReadyForRoom !== roomId)
    return <PlayerMessage title="Opening the room…" detail="Keep this screen open for a moment." />;
  return (
    <main
      id="main"
      className="things-game things-game--night flex items-center justify-center gap-6 px-6 text-white"
    >
      {nameLoaded && name && !editingName ? (
        <div className="w-full max-w-sm text-center">
          <p className="font-mono text-micro uppercase tracking-[0.2em] text-white/45">
            room {roomId}
          </p>
          <h1 className="mt-3 font-serif text-5xl font-semibold">Joining as {name}</h1>
          <button
            type="button"
            onClick={() => void handleJoin()}
            disabled={joining}
            className="mt-7 min-h-14 w-full rounded-full bg-[var(--things-amber)] px-6 font-mono text-sm font-bold text-black disabled:opacity-40"
          >
            {joining ? "joining…" : `join as ${name}`}
          </button>
          <button
            type="button"
            onClick={changeName}
            disabled={joining}
            className="mt-3 min-h-11 font-mono text-xs underline underline-offset-4 disabled:opacity-40"
          >
            change name
          </button>
        </div>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void handleJoin();
          }}
          className="w-full max-w-sm text-center"
        >
          <p className="font-mono text-micro uppercase tracking-[0.2em] text-white/45">
            room {roomId}
          </p>
          <h1 className="mt-3 font-serif text-5xl font-semibold">What should we call you?</h1>
          <label htmlFor="party-name" className="sr-only">
            Your display name
          </label>
          <input
            id="party-name"
            name="playerName"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={32}
            autoComplete="name"
            enterKeyHint="go"
            placeholder="Your name"
            className="mt-7 min-h-14 w-full rounded-full border border-white/20 bg-white/[0.06] px-5 text-center font-serif text-xl placeholder:text-white/30"
          />
          <button
            type="submit"
            disabled={!name.trim() || joining}
            className="mt-4 min-h-14 w-full rounded-full bg-[var(--things-amber)] px-6 font-mono text-sm font-bold text-black disabled:opacity-35"
          >
            {joining ? "joining…" : "join the room"}
          </button>
          <p aria-live="polite" className="mt-4 min-h-5 font-mono text-xs text-amber-200">
            {message}
          </p>
        </form>
      )}
      <GameNavigationLinks gamePath="/things/spelling-party" />
    </main>
  );
}

function PartyPlayerGame({ credentials }: { credentials: PartyPlayerCredentials }) {
  const navigate = useGameNavigate();
  const isHost = Boolean(credentials.presenterToken);
  const live = usePartyLiveSnapshot({
    roomId: credentials.roomId,
    role: "player",
    credential: credentials.playerToken,
    playerId: credentials.playerId,
    presenterToken: credentials.presenterToken,
    initialSnapshot: credentials.snapshot,
  });
  useSafeGameNavigation(live.snapshot?.phase === "lobby" || live.snapshot?.phase === "finished");
  useUpdateReloadSafety(
    "spelling-party-player",
    live.snapshot?.phase === "lobby" || live.snapshot?.phase === "finished",
  );
  useWakeLock(live.snapshot?.phase === "countdown" || live.snapshot?.phase === "answer");
  const stage = useSynchronizedPartyStage(live.snapshot, live.clockOffset);
  const [draft, setDraft] = useState(credentials.snapshot.player?.draft ?? "");
  const draftRevision = useRef(credentials.snapshot.player?.draftRevision ?? 0);
  const roundRef = useRef(credentials.snapshot.round?.roundId ?? "");
  const hiddenAt = useRef<number | null>(null);
  const priorLocked = useRef(false);
  const priorPhase = useRef(live.snapshot?.phase);
  const playedAudio = useRef(new Set<string>());
  const [endConfirmationOpen, setEndConfirmationOpen] = useState(false);
  const { prompt, dialog } = useActionDialog();
  const [sentenceClueConfirmationOpen, setSentenceClueConfirmationOpen] = useState(false);
  const [removePlayerIds, setRemovePlayerIds] = useState<string[] | null>(null);
  const [nudgedIds, setNudgedIds] = useState<string[] | null>(null);
  const nudgedRef = useRef<string[] | null>(null);
  nudgedRef.current = nudgedIds;
  const [confirmingStart, setConfirmingStart] = useState(false);
  const [requestingSentenceClue, setRequestingSentenceClue] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const haptics = useWebHaptics();
  // Everything this game plays is the word itself, so two states is the honest set here.
  const sound = useGameSound(partyBrowserKeys.muted(), ["all", "off"]);
  const muted = !sound.effects;
  const toggleSound = sound.cycle;
  const previousStartRequest = useRef<string | null>(null);
  const flushingActions = useRef(false);
  const queueKey = partyBrowserKeys.pendingActions(credentials.roomId, credentials.playerId);
  const { roomUnavailable, markUnavailable } = useRoomUnavailableRecovery({
    roomKey: credentials.roomId,
    unavailable: live.ended,
    onUnavailable: () => {
      sessionStorage.removeItem(partyBrowserKeys.invite(credentials.roomId));
      removeStorageKeys(localStorage, [playerKey(credentials.roomId), queueKey]);
      removeStoragePrefix(localStorage, partyBrowserKeys.draftPrefix(credentials.roomId));
      removeStorageKeys(localStorage, [partyBrowserKeys.presenterRecovery(credentials.roomId)]);
    },
  });
  const dispatchPresenterAction = useReliableMultiplayerAction(
    (action: MultiplayerActionInput<PartyPresenterAction>, actionId) =>
      applyPresenterActionFn({
        data: {
          roomId: credentials.roomId,
          presenterToken: credentials.presenterToken ?? "",
          action:
            action.type === "round.start"
              ? { ...action, actionId }
              : { actionId, type: action.type },
        },
      }),
    `${credentials.roomId}:${credentials.playerId}:${live.snapshot?.sequence ?? "loading"}`,
  );

  const queued = useCallback((): PartyPlayerAction[] => {
    return readExpiringLocalValue<PartyPlayerAction[]>(queueKey) ?? [];
  }, [queueKey]);
  const enqueue = useCallback(
    (action: PartyPlayerAction) => {
      const waiting = queued();
      if (
        action.type === "draft.update" &&
        waiting.some(
          (candidate) =>
            candidate.type === "draft.update" &&
            candidate.roundId === action.roundId &&
            candidate.draftRevision > action.draftRevision,
        )
      )
        return;
      const next = [
        ...waiting.filter(
          (candidate) =>
            candidate.actionId !== action.actionId &&
            !(
              action.type === "draft.update" &&
              candidate.type === "draft.update" &&
              candidate.roundId === action.roundId
            ),
        ),
        action,
      ].slice(-40);
      writeExpiringLocalValue(queueKey, next, credentials.expiresAt);
    },
    [credentials.expiresAt, queueKey, queued],
  );

  const send = useCallback(
    async (action: PartyPlayerAction, buffer = true) => {
      try {
        const result = await applyPlayerActionFn({
          data: {
            roomId: credentials.roomId,
            playerId: credentials.playerId,
            playerToken: credentials.playerToken,
            action,
          },
        });
        if (result.snapshot && !isHost) live.setSnapshot(result.snapshot);
        if (!result.accepted) {
          if (result.errorCode === "room_unavailable") markUnavailable();
          if (!result.retryable) {
            const remaining = queued().filter(({ actionId }) => actionId !== action.actionId);
            if (remaining.length)
              writeExpiringLocalValue(queueKey, remaining, credentials.expiresAt);
            else localStorage.removeItem(queueKey);
          }
          live.setMessage(result.error ?? "That action is no longer available.");
          return false;
        }
        const waiting = queued();
        const remaining = waiting.filter(
          (candidate) =>
            candidate.actionId !== action.actionId &&
            !(
              action.type === "draft.update" &&
              candidate.type === "draft.update" &&
              candidate.roundId === action.roundId &&
              candidate.draftRevision <= action.draftRevision
            ),
        );
        if (remaining.length) writeExpiringLocalValue(queueKey, remaining, credentials.expiresAt);
        else localStorage.removeItem(queueKey);
        // A draft goes out while someone types. It only clears the message about an earlier failed
        // send, and nobody else sees it, so it must not make every phone read the room again.
        if (action.type === "draft.update") {
          if (waiting.length) live.setMessage(null);
          return true;
        }
        live.notify();
        live.setMessage(null);
        if (isHost) await live.refresh();
        return true;
      } catch {
        if (buffer) enqueue(action);
        live.setMessage("Saved on this phone. Reconnecting…");
        return false;
      }
    },
    [
      credentials.expiresAt,
      credentials.playerId,
      credentials.playerToken,
      credentials.roomId,
      enqueue,
      isHost,
      live,
      markUnavailable,
      queueKey,
      queued,
    ],
  );

  // Held in a ref for the same reason as `flushRef` below.
  const sendRef = useRef(send);
  sendRef.current = send;
  const sentDraft = useRef({ roundId: "", revision: 0, at: 0 });
  const [lockFailedIn, setLockFailedIn] = useState("");

  const flush = useCallback(async () => {
    if (flushingActions.current) return;
    flushingActions.current = true;
    try {
      for (const action of queued()) {
        const ok = await send(action, false);
        if (!ok && queued().some(({ actionId }) => actionId === action.actionId)) break;
      }
    } finally {
      flushingActions.current = false;
    }
  }, [queued, send]);
  // `flush` gets a new identity on almost every render (the live snapshot it
  // closes over is rebuilt each time), and the stage clock re-renders this
  // component ~12×/s. Held in a ref so the retry interval survives renders —
  // depending on `flush` here rebuilt the timer before it could ever fire and
  // re-sent queued actions at render frequency.
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    if (live.connectionState !== "connected") return;
    void flushRef.current();
    // The socket can remain healthy while one HTTPS request is lost. Keep the durable outbox
    // moving without waiting for a WebSocket reconnect that may never be necessary.
    const timer = window.setInterval(() => void flushRef.current(), 3_000);
    return () => window.clearInterval(timer);
  }, [live.connectionState]);

  const snapshot = live.snapshot;
  const setLiveMessage = live.setMessage;
  const round = snapshot?.round;
  const player = snapshot?.player;
  const recoveredHost = isHost
    ? readExpiringLocalValue<{ joinToken?: string }>(
        partyBrowserKeys.presenterRecovery(credentials.roomId),
      )
    : null;
  const hostJoinToken =
    typeof window !== "undefined"
      ? (sessionStorage.getItem(partyBrowserKeys.invite(credentials.roomId)) ??
        recoveredHost?.joinToken)
      : null;
  const hostInvite =
    isHost && hostJoinToken
      ? buildPartyPlayerInviteUrl(location.origin, credentials.roomId, hostJoinToken)
      : null;

  useEffect(() => {
    const requestId = player?.startRequestId ?? null;
    if (!requestId || requestId === previousStartRequest.current) return;
    previousStartRequest.current = requestId;
    setLiveMessage("The host wants to start — tap “I’m ready” if you stepped away.");
    void haptics.trigger("heavy");
  }, [haptics, player?.startRequestId, setLiveMessage]);

  const everyoneReady = live.snapshot?.players.every(({ ready }) => ready) ?? true;
  const snapshotPhase = live.snapshot?.phase;
  useEffect(() => {
    if (snapshotPhase !== "lobby" || everyoneReady) setNudgedIds(null);
  }, [everyoneReady, snapshotPhase]);

  // Recorded audio is safe to play anywhere. `spokenWord` is the answer in plain text and only the
  // host is ever sent it, so custom decks still speak on the host's device alone.
  const canHearWord = Boolean(round?.wordAudioUrl) || isHost;
  useEffect(() => {
    if (muted || !canHearWord || !round || snapshot?.phase !== "countdown") return;
    const audio = round.wordAudioUrl ? new Audio(round.wordAudioUrl) : null;
    if (audio) {
      audio.preload = "auto";
      audio.load();
    }
    const delay = Math.max(0, round.audioPlaysAt - (Date.now() + live.clockOffset));
    const timer = window.setTimeout(() => {
      if (playedAudio.current.has(`word:${round.roundId}`)) return;
      playedAudio.current.add(`word:${round.roundId}`);
      void playPartySpeech(round.wordAudioUrl, round.spokenWord, round.speechLocale).then(
        (played) => {
          if (!played) setLiveMessage("Tap ‘play word again’—this phone blocked automatic audio.");
        },
      );
    }, delay);
    return () => window.clearTimeout(timer);
  }, [canHearWord, live.clockOffset, muted, round, setLiveMessage, snapshot?.phase]);

  useEffect(() => {
    if (muted) return;
    const clue = round?.activeClue;
    if (!clue || (!clue.audioUrl && !isHost)) return;
    if (playedAudio.current.has(`clue:${clue.id}`)) return;
    playedAudio.current.add(`clue:${clue.id}`);
    void playPartySpeech(clue.audioUrl, clue.speechText, round?.speechLocale).then((played) => {
      if (!played) setLiveMessage("Tap the clue notice to play it.");
    });
  }, [isHost, muted, round?.activeClue, round?.speechLocale, setLiveMessage]);
  useEffect(() => {
    if (!round || !player) return;
    const key = partyBrowserKeys.draft(credentials.roomId, round.roundId);
    if (roundRef.current !== round.roundId) {
      if (roundRef.current)
        localStorage.removeItem(partyBrowserKeys.draft(credentials.roomId, roundRef.current));
      roundRef.current = round.roundId;
      const local = readExpiringLocalValue<{ draft: string; revision: number }>(key);
      if (local && local.revision > player.draftRevision) {
        setDraft(local.draft);
        draftRevision.current = local.revision;
      } else {
        setDraft(player.draft);
        draftRevision.current = player.draftRevision;
      }
    } else if (player.draftRevision > draftRevision.current) {
      setDraft(player.draft);
      draftRevision.current = player.draftRevision;
    }
  }, [credentials.roomId, player, round]);

  const roundId = round?.roundId;
  const answerLocksAt = round?.answerLocksAt ?? 0;
  const savedRevision = player?.draftRevision ?? 0;
  useEffect(() => {
    if (!roundId || snapshot?.phase !== "answer" || player?.locked) return;
    const revision = draftRevision.current;
    const key = partyBrowserKeys.draft(credentials.roomId, roundId);
    writeExpiringLocalValue(key, { draft, revision }, credentials.expiresAt);
    const unsent = () =>
      revision > savedRevision &&
      (sentDraft.current.roundId !== roundId || revision > sentDraft.current.revision);
    if (!unsent()) return;
    // At most one send a second while typing, with the last letters sent before answers lock.
    const now = Date.now();
    const nextSend = sentDraft.current.at + DRAFT_INTERVAL_MS - now;
    const lastChance = answerLocksAt - DRAFT_LOCK_MARGIN_MS - (now + live.clockOffset);
    const sendDraft = () => {
      if (!unsent()) return;
      sentDraft.current = { roundId, revision, at: Date.now() };
      void sendRef.current({
        actionId: crypto.randomUUID(),
        type: "draft.update",
        roundId,
        draft,
        draftRevision: revision,
      });
    };
    const timer = window.setTimeout(
      sendDraft,
      Math.max(0, Math.min(Math.max(DRAFT_DELAY_MS, nextSend), lastChance)),
    );
    // Phones pause timers once the page is hidden.
    const sendIfHidden = () => {
      if (document.hidden) sendDraft();
    };
    document.addEventListener("visibilitychange", sendIfHidden);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", sendIfHidden);
    };
  }, [
    answerLocksAt,
    credentials.expiresAt,
    credentials.roomId,
    draft,
    live.clockOffset,
    player?.locked,
    roundId,
    savedRevision,
    snapshot?.phase,
  ]);

  const canType = snapshot?.phase === "answer" && !player?.locked;
  const connectionLabel =
    live.connectionState === "offline"
      ? canType
        ? "offline · draft saved"
        : "offline"
      : canType
        ? "reconnecting · draft saved"
        : "reconnecting";
  const addLetter = useCallback(
    (letter: string) => {
      if (!canType) return;
      setDraft((current) => (current.length >= 32 ? current : `${current}${letter}`));
      draftRevision.current += 1;
      void haptics.trigger("selection");
    },
    [canType, haptics],
  );
  const backspace = useCallback(() => {
    if (!canType) return;
    setDraft((current) => current.slice(0, -1));
    draftRevision.current += 1;
    void haptics.trigger("nudge");
  }, [canType, haptics]);
  const lock = useCallback(async () => {
    if (!round || !canType) return;
    const revision = draftRevision.current;
    sentDraft.current = { roundId: round.roundId, revision, at: Date.now() };
    setLockFailedIn("");
    // No letters are taken after a lock, so it waits for them and is never saved to send later.
    const accepted =
      (await send({
        actionId: crypto.randomUUID(),
        type: "draft.update",
        roundId: round.roundId,
        draft,
        draftRevision: revision,
      })) &&
      (await send(
        { actionId: crypto.randomUUID(), type: "answer.lock", roundId: round.roundId },
        false,
      ));
    if (accepted) void haptics.trigger("success");
    else setLockFailedIn(round.roundId);
  }, [canType, draft, haptics, round, send]);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (!canType || endConfirmationOpen || sentenceClueConfirmationOpen) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable], [role='dialog']")) return;
      const control = target?.closest<HTMLElement>("button, a");
      if (/^[a-z]$/i.test(event.key)) {
        event.preventDefault();
        // Typing moves on from the last button used, so Enter locks the answer again.
        control?.blur();
        addLetter(event.key.toLocaleUpperCase());
      } else if (event.key === "Backspace") {
        event.preventDefault();
        backspace();
      } else if (event.key === "Enter" && !control) {
        event.preventDefault();
        void lock();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [addLetter, backspace, canType, endConfirmationOpen, lock, sentenceClueConfirmationOpen]);

  const sendClueRequest = async (clue: PartyClueKind) => {
    if (!round) return;
    await send({
      actionId: crypto.randomUUID(),
      type: "clue.request",
      roundId: round.roundId,
      clue,
    });
  };
  const requestClue = (clue: PartyClueKind) => {
    if (clue === "sentence") {
      setSentenceClueConfirmationOpen(true);
      return;
    }
    void sendClueRequest(clue);
  };
  const confirmSentenceClue = async () => {
    setRequestingSentenceClue(true);
    try {
      await sendClueRequest("sentence");
      setSentenceClueConfirmationOpen(false);
    } finally {
      setRequestingSentenceClue(false);
    }
  };

  useEffect(() => {
    const handleVisibility = () => {
      if (document.hidden && snapshot?.phase === "answer") hiddenAt.current = Date.now();
      else if (!document.hidden && hiddenAt.current && round) {
        const hiddenMs = Date.now() - hiddenAt.current;
        hiddenAt.current = null;
        if (hiddenMs >= 1_000)
          void send({
            actionId: crypto.randomUUID(),
            type: "integrity.notice",
            roundId: round.roundId,
            hiddenMs,
          });
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, [round, send, snapshot?.phase]);

  useEffect(() => {
    if (player?.locked && !priorLocked.current)
      void haptics.trigger(player.lockedAutomatically ? "selection" : "success");
    priorLocked.current = player?.locked ?? false;
    if (snapshot?.phase === "reveal" && priorPhase.current !== "reveal") {
      const answer = round?.answers?.find(({ playerId }) => playerId === credentials.playerId);
      void haptics.trigger(answer?.correct ? "success" : "nudge");
    }
    if (snapshot?.phase === "answer" && priorPhase.current !== "answer")
      void haptics.trigger("selection");
    if (snapshot?.phase === "finished" && priorPhase.current !== "finished")
      void haptics.trigger("success");
    priorPhase.current = snapshot?.phase;
  }, [
    credentials.playerId,
    haptics,
    player?.locked,
    player?.lockedAutomatically,
    round?.answers,
    snapshot?.phase,
  ]);

  const previousTick = useRef("");
  useEffect(() => {
    if (/^[123]$/.test(stage.label) && stage.label !== previousTick.current)
      void haptics.trigger("selection");
    previousTick.current = stage.label;
  }, [haptics, stage.label]);

  useEffect(() => {
    if (snapshot?.phase !== "finished") return;
    localStorage.removeItem(queueKey);
    removeStoragePrefix(localStorage, partyBrowserKeys.draftPrefix(credentials.roomId));
  }, [credentials.roomId, queueKey, snapshot?.phase]);

  // The room clamps its own expiry when a game finishes and restores it on a rematch. Tracking that
  // keeps the stored credentials alive exactly as long as the room, through any number of games.
  const roomExpiry = snapshot?.expiresAt;
  useEffect(() => {
    if (!roomExpiry) return;
    writeExpiringLocalValue(
      playerKey(credentials.roomId),
      { ...credentials, expiresAt: roomExpiry },
      roomExpiry,
    );
  }, [credentials, roomExpiry]);

  const setReady = async (ready: boolean) => {
    // Readying up is the one tap every player makes before a round, which makes it the place to
    // buy this device permission to speak later — Safari only allows audio after a real gesture.
    if (ready) unlockPartyAudio();
    const accepted = await send({
      actionId: crypto.randomUUID(),
      type: "readiness.set",
      ready,
    });
    if (accepted) void haptics.trigger("selection");
  };

  const sendHostAction = async (type: PartyPresenterAction["type"], removePlayerIds?: string[]) => {
    if (!credentials.presenterToken) return;
    unlockPartyAudio();
    try {
      const result = await dispatchPresenterAction(
        type === "round.start" ? { type, removePlayerIds } : { type },
      );
      if (!result.accepted) {
        if (result.errorCode === "room_unavailable") markUnavailable();
        live.setMessage(result.error ?? "That action is not ready yet.");
        if (result.errorCode === "players_not_ready" && result.snapshot) {
          const removable = result.snapshot.players.filter(
            ({ id, ready }) => !ready && id !== credentials.playerId,
          );
          if (result.snapshot.player?.ready && removable.length > 0) {
            const ids = removable.map(({ id }) => id);
            // First attempt buzzes the stragglers; a second attempt offers to go without them.
            if (nudgedRef.current) setRemovePlayerIds(ids);
            else {
              setNudgedIds(ids);
              live.setMessage(
                `Buzzed ${removable.map(({ name }) => name).join(" and ")} — start again to go without them.`,
              );
            }
          }
        }
        live.notify();
        return;
      }
      setRemovePlayerIds(null);
      setNudgedIds(null);
      live.notify();
      await live.refresh();
    } catch {
      live.setMessage("Reconnecting… Try that once more.");
    }
  };

  const confirmStart = async () => {
    if (!removePlayerIds) return;
    setConfirmingStart(true);
    try {
      await sendHostAction("round.start", removePlayerIds);
    } finally {
      setConfirmingStart(false);
    }
  };

  // Safari blocks autoplay until a device has had a real tap, so every player needs this escape
  // hatch — not just the host. It replays locally and never touches the room's clue budget.
  const replayWordAudio = () => {
    if (round)
      void playPartySpeech(round.wordAudioUrl, round.spokenWord, round.speechLocale).then(
        (played) => {
          if (!played) live.setMessage("Audio could not play on this phone.");
        },
      );
  };

  const handleLeave = async () => {
    setLeaving(true);
    await exitRoom(
      () =>
        isHost && credentials.presenterToken
          ? closePartyRoomFn({
              data: { roomId: credentials.roomId, presenterToken: credentials.presenterToken },
            })
          : send({ actionId: crypto.randomUUID(), type: "room.leave" }),
      () => {
        removeStorageKeys(sessionStorage, [partyBrowserKeys.invite(credentials.roomId)]);
        removeStorageKeys(localStorage, [playerKey(credentials.roomId), queueKey]);
        removeStoragePrefix(localStorage, partyBrowserKeys.draftPrefix(credentials.roomId));
        removeStorageKeys(localStorage, [partyBrowserKeys.presenterRecovery(credentials.roomId)]);
        void navigate({ to: "/things/spelling-party", replace: true });
      },
    );
  };

  const leaderboard = useMemo(
    () =>
      [...(snapshot?.players ?? [])].sort(
        (a, b) => b.score - a.score || a.name.localeCompare(b.name),
      ),
    [snapshot?.players],
  );
  if (roomUnavailable)
    return (
      <GameFrame tone="night" className="text-white">
        <RoomUnavailableState gameName="spelling party" gamePath="/things/spelling-party" />
      </GameFrame>
    );
  if (!snapshot)
    return <PlayerMessage title="Rejoining…" detail={live.message ?? "Your place is saved."} />;
  const ownReveal = round?.answers?.find(({ playerId }) => playerId === credentials.playerId);
  return (
    <GameFrame tone="night" className="text-white">
      <ThingsRoomHeader
        tone="night"
        back={<Link to="/things/spelling-party">← spelling party</Link>}
        roomId={credentials.roomId}
        connection={live.connectionState}
        connectionLabel={connectionLabel}
        detail={isHost ? "hosting" : undefined}
        right={
          <>
            <button
              type="button"
              onClick={toggleSound}
              aria-pressed={!muted}
              className="things-room-header-utility"
              title="Sound on this device only"
            >
              {muted ? "♪ off" : "♪ on"}
            </button>
            <button
              type="button"
              onClick={() => setEndConfirmationOpen(true)}
              className="things-room-header-cta"
              aria-haspopup="dialog"
            >
              {isHost ? "end party" : "leave game"}
            </button>
          </>
        }
      />
      {snapshot.phase === "lobby" ? (
        <button
          type="button"
          onClick={async () => {
            const current =
              snapshot.players.find(({ id }) => id === credentials.playerId)?.name ?? "";
            const nextName = (
              await prompt({
                tone: "dark",
                eyebrow: "player name",
                title: "What should we call you?",
                description: "This name is shown to everyone in the room.",
                label: "Name",
                defaultValue: current,
                confirmLabel: "save name",
                required: true,
              })
            )?.trim();
            if (nextName && nextName !== current)
              void send({
                actionId: crypto.randomUUID(),
                type: "player.rename",
                name: nextName,
              });
          }}
          className="mx-auto min-h-11 font-mono text-xs text-white/55 underline"
        >
          change my name
        </button>
      ) : null}
      <main
        id="main"
        data-phase={snapshot.phase}
        className="party-player-main mx-auto flex w-full max-w-lg flex-1 flex-col px-5 pb-8 text-center"
      >
        <p className="party-round-eyebrow mt-4 font-mono text-micro uppercase tracking-[0.2em] text-white/45">
          {round ? `word ${round.number} of ${round.total}` : snapshot.deckName}
        </p>
        {snapshot.phase === "lobby" ? (
          <section className="flex flex-1 flex-col justify-center py-6">
            <LobbyIntro
              title={isHost ? "Get everyone on a phone." : "You’re in."}
              description={
                isHost
                  ? "Type one answer on each phone, then compare the spellings when time is up."
                  : "The host will start when everyone is ready."
              }
            />
            <MultiplayerLobby
              rules="The host reads the clue aloud. Everyone types one answer on their own phone, and the room compares the spellings when time is up."
              actions={
                isHost ? (
                  <button
                    type="button"
                    onClick={() => void sendHostAction("round.start")}
                    className="min-h-16 w-full rounded-full bg-[var(--things-amber)] px-6 font-mono text-sm font-bold text-black"
                  >
                    {nudgedIds
                      ? `start without ${snapshot.players
                          .filter(({ id, ready }) => !ready && id !== credentials.playerId)
                          .map(({ name }) => name)
                          .join(" and ")}`
                      : "start game"}
                  </button>
                ) : null
              }
              currentPlayerId={credentials.playerId}
              inviteLabel="room code"
              inviteText="Join our spelling party."
              inviteTitle="Spelling party"
              inviteUrl={isHost ? hostInvite : null}
              onReadyChange={(ready) => void setReady(ready)}
              onRename={async () => {
                const current =
                  snapshot.players.find(({ id }) => id === credentials.playerId)?.name ?? "";
                const nextName = (
                  await prompt({
                    tone: "dark",
                    eyebrow: "player name",
                    title: "What should we call you?",
                    description: "This name is shown to everyone in the room.",
                    label: "Name",
                    defaultValue: current,
                    confirmLabel: "save name",
                    required: true,
                  })
                )?.trim();
                if (nextName && nextName !== current)
                  void send({
                    actionId: crypto.randomUUID(),
                    type: "player.rename",
                    name: nextName,
                  });
              }}
              players={snapshot.players.map((player) => ({
                id: player.id,
                name: player.name,
                ready: player.ready,
                left: player.left,
              }))}
              ready={player?.ready ?? true}
              roomId={credentials.roomId}
            />
          </section>
        ) : snapshot.phase === "finished" ? (
          <section className="flex flex-1 flex-col justify-center">
            <h1 className="font-serif text-5xl font-semibold">
              {snapshot.gameNumber > 1 ? `Game ${snapshot.gameNumber} scores.` : "Final scores."}
            </h1>
            <ScoreList players={leaderboard} showSession={snapshot.gameNumber > 1} />
            {isHost ? (
              <>
                <button
                  type="button"
                  onClick={() => void sendHostAction("game.replay")}
                  className="mt-8 min-h-14 w-full rounded-full bg-[var(--things-amber)] px-6 font-mono text-sm font-bold text-black"
                >
                  play again · same people
                </button>
                <button
                  type="button"
                  onClick={() => void sendHostAction("game.lobby")}
                  className="mt-3 min-h-12 w-full rounded-full border border-white/20 px-6 font-mono text-xs"
                >
                  back to the lobby to add people
                </button>
                <button
                  type="button"
                  onClick={() => void handleLeave()}
                  className="mt-3 min-h-11 w-full font-mono text-xs text-white/45"
                >
                  end the party
                </button>
              </>
            ) : (
              <p aria-live="polite" className="mt-8 text-center font-mono text-xs text-white/45">
                waiting for the host to start another game
              </p>
            )}
          </section>
        ) : (
          <>
            <section className="party-round-stage pt-8">
              <TextMorph
                as="h1"
                className="break-words font-serif text-6xl font-semibold leading-none [overflow-wrap:anywhere]"
              >
                {stage.label}
              </TextMorph>
              {stage.seconds !== null && snapshot.phase !== "reveal" ? (
                <p className="mt-4 font-mono text-xl text-white/55">{stage.seconds}s</p>
              ) : null}
            </section>
            {snapshot.phase === "answer" && !player?.locked ? (
              <>
                <DraftDisplay draft={draft} />
                <PartyKeyboard onLetter={addLetter} onBackspace={backspace} />
                <button
                  type="button"
                  onClick={() => void lock()}
                  className="party-lock-answer mt-4 min-h-14 w-full rounded-full bg-[var(--things-amber)] px-6 font-mono text-sm font-bold text-black"
                >
                  lock it in
                </button>
                <div className="party-clue-controls mt-5 grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={round?.repeatUsed}
                    onClick={() => requestClue("repeat")}
                    className="min-h-12 rounded-full border border-white/15 px-2 font-mono text-micro disabled:opacity-30"
                  >
                    hear again
                  </button>
                  <button
                    type="button"
                    disabled={round?.definitionUsed}
                    onClick={() => requestClue("definition")}
                    className="min-h-12 rounded-full border border-white/15 px-2 font-mono text-micro disabled:opacity-30"
                  >
                    definition
                  </button>
                  <button
                    type="button"
                    disabled={!round?.sentenceCluesRemaining}
                    onClick={() => requestClue("sentence")}
                    className="min-h-12 rounded-full border border-white/15 px-2 font-mono text-micro disabled:opacity-30"
                  >
                    sentence · {round?.sentenceCluesRemaining}
                  </button>
                </div>
              </>
            ) : null}
            {(snapshot.phase === "answer" || snapshot.phase === "locked") && player?.locked ? (
              <section className="flex flex-1 flex-col justify-center">
                <h2 className="font-serif text-4xl font-semibold">Locked in.</h2>
                <p className="mt-3 font-serif text-lg text-white/55">Waiting for everyone else.</p>
              </section>
            ) : null}
            {snapshot.phase === "reveal" && round ? (
              <section className="mt-8">
                <p className="font-mono text-micro uppercase tracking-[0.18em] text-white/45">
                  {ownReveal?.correct
                    ? "correct"
                    : ownReveal?.distance === 1
                      ? "one letter away"
                      : "not this time"}
                </p>
                <p className="mt-4 font-serif text-2xl text-white/60">
                  you wrote · {ownReveal?.answer || "no answer"}
                </p>
                {round.answers ? (
                  <PartyClosenessBoard
                    answers={round.answers}
                    currentPlayerId={credentials.playerId}
                  />
                ) : null}
                <p className="mt-6 font-serif text-lg text-white/50">
                  Scores are saved for the final reveal.
                </p>
                <PartyRoundCooldown
                  progress={stage.cooldownProgress}
                  seconds={stage.seconds}
                  finalRound={round.number >= round.total}
                  onTogglePause={
                    isHost
                      ? () =>
                          void sendHostAction(
                            round.nextRoundAt === null ? "round.resume" : "round.pause",
                          )
                      : undefined
                  }
                />
              </section>
            ) : null}
          </>
        )}
        {canHearWord &&
        !muted &&
        round &&
        snapshot.phase !== "lobby" &&
        snapshot.phase !== "finished" &&
        snapshot.phase !== "reveal" ? (
          <button
            type="button"
            onClick={replayWordAudio}
            className="party-host-replay mx-auto mt-4 min-h-11 px-4 font-mono text-xs text-white/55"
          >
            play word again
          </button>
        ) : null}
        {snapshot.recentClues.at(-1) ? (
          (snapshot.recentClues.at(-1)?.audioUrl || isHost) && !muted ? (
            <button
              type="button"
              onClick={() => {
                const clue = snapshot.recentClues.at(-1);
                if (clue) void playPartySpeech(clue.audioUrl, clue.speechText, round?.speechLocale);
              }}
              className="party-recent-clue mt-4 min-h-11 font-mono text-xs text-amber-200"
            >
              {snapshot.recentClues.at(-1)?.message}
            </button>
          ) : (
            <p className="party-recent-clue mt-4 font-mono text-xs text-amber-200">
              {snapshot.recentClues.at(-1)?.message}
            </p>
          )
        ) : null}
        <p
          aria-live="polite"
          className="party-live-message mt-3 min-h-5 font-mono text-xs text-amber-200"
        >
          {canType && lockFailedIn === round?.roundId
            ? "Not locked in yet. Tap “lock it in” again."
            : live.message}
        </p>
      </main>
      {endConfirmationOpen ? (
        <EndGameDialog
          tone="dark"
          eyebrow={isHost ? "end party" : "leave game"}
          title={isHost ? "End for everyone?" : "Leave this game?"}
          description={
            isHost
              ? "The room will close and every player’s game will end. This cannot be undone."
              : "Your place in this game will be cleared. You cannot rejoin after the round starts."
          }
          confirmLabel={isHost ? "end party" : "leave game"}
          pending={leaving}
          onCancel={() => setEndConfirmationOpen(false)}
          onConfirm={() => void handleLeave()}
        />
      ) : null}
      {sentenceClueConfirmationOpen ? (
        <GameActionDialog
          tone="dark"
          eyebrow="sentence clue"
          title="Use a shared clue?"
          description={`This uses one of the room’s ${round?.sentenceCluesRemaining ?? 0} sentence clues for everyone.`}
          cancelLabel="keep clue"
          confirmLabel="use clue"
          pending={requestingSentenceClue}
          pendingLabel="requesting…"
          onCancel={() => setSentenceClueConfirmationOpen(false)}
          onConfirm={() => void confirmSentenceClue()}
        />
      ) : null}
      {removePlayerIds ? (
        <GameActionDialog
          tone="dark"
          eyebrow="players not ready"
          title={
            snapshot.players.some(({ id, ready }) => removePlayerIds.includes(id) && !ready)
              ? "Start without them?"
              : "Everyone is ready now."
          }
          description={(() => {
            const names = snapshot.players
              .filter(({ id, ready }) => removePlayerIds.includes(id) && !ready)
              .map(({ name }) => name);
            return names.length
              ? `${names.join(" and ")} will be removed from this game.`
              : "No one will be removed.";
          })()}
          cancelLabel="keep waiting"
          confirmLabel={
            snapshot.players.some(({ id, ready }) => removePlayerIds.includes(id) && !ready)
              ? "remove & start"
              : "start game"
          }
          pending={confirmingStart}
          pendingLabel="starting…"
          onCancel={() => setRemovePlayerIds(null)}
          onConfirm={() => void confirmStart()}
        />
      ) : null}
      {dialog}
    </GameFrame>
  );
}

/** Long enough for a restored draft to be on screen before it is sent. */
const DRAFT_DELAY_MS = 140;
const DRAFT_INTERVAL_MS = 1_000;
/** The last send leaves this long before answers lock, so it arrives in time. */
const DRAFT_LOCK_MARGIN_MS = 750;

const KEY_ROWS = ["QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM"];

function DraftDisplay({ draft }: { draft: string }) {
  const rail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    rail.current?.scrollTo({ left: rail.current.scrollWidth, behavior: "smooth" });
  }, [draft]);
  return (
    <div
      ref={rail}
      className="party-draft-display mt-8 h-16 overflow-x-auto overflow-y-hidden overscroll-x-contain"
      aria-label={draft ? `Your spelling: ${draft.split("").join(" ")}` : "Your spelling is blank"}
    >
      <div className="mx-auto flex h-16 w-max min-w-full items-center justify-center gap-1.5 px-1">
        {draft.split("").map((letter, index) => (
          <span
            key={`${index}-${letter}`}
            className="flex h-12 min-w-9 items-center justify-center rounded-xl border border-white/20 bg-white/[0.07] px-2 font-mono text-xl"
          >
            {letter}
          </span>
        ))}
        {!draft ? <span className="font-serif text-lg text-white/35">start typing</span> : null}
      </div>
    </div>
  );
}

function PartyKeyboard({
  onLetter,
  onBackspace,
}: {
  onLetter: (letter: string) => void;
  onBackspace: () => void;
}) {
  return (
    <div
      className="party-keyboard mt-6 grid select-none gap-2 touch-manipulation"
      aria-label="Spelling keyboard"
      // Clicking a letter leaves no button focused, so Enter still locks the answer.
      onMouseDown={(event) => {
        event.preventDefault();
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      }}
    >
      {KEY_ROWS.map((row, rowIndex) => (
        <div
          key={row}
          className={`party-keyboard-row grid gap-1.5 ${
            rowIndex === 0
              ? "grid-cols-10"
              : rowIndex === 1
                ? "grid-cols-9 px-[5%]"
                : "grid-cols-[repeat(7,minmax(0,1fr))_1.45fr] px-[8%]"
          }`}
        >
          {row.split("").map((letter) => (
            <button
              key={letter}
              type="button"
              aria-label={letter}
              onClick={() => onLetter(letter)}
              className="h-13 min-w-0 rounded-xl border border-white/15 bg-white/[0.07] font-mono text-sm shadow-sm focus-visible:ring-2 focus-visible:ring-white/75 active:translate-y-px active:bg-white/20"
            >
              {letter}
            </button>
          ))}
          {rowIndex === 2 ? (
            <button
              type="button"
              aria-label="Backspace"
              onClick={onBackspace}
              className="h-13 min-w-0 rounded-xl border border-white/15 bg-white/[0.07] font-mono text-base shadow-sm focus-visible:ring-2 focus-visible:ring-white/75 active:translate-y-px active:bg-white/20"
            >
              ⌫
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}
function ScoreList({
  players,
  showSession = false,
}: {
  players: Array<{ id: string; name: string; score: number; sessionScore?: number }>;
  showSession?: boolean;
}) {
  return (
    <ol className="mt-8 border-t border-white/12">
      {players.map((player, index) => (
        <li
          key={player.id}
          className="grid grid-cols-[2rem_1fr_auto] items-center gap-3 border-b border-white/12 py-3 text-left transition-transform motion-reduce:transition-none"
        >
          <span className="font-mono text-xs text-white/40">{index + 1}</span>
          <span className="font-serif text-xl">{player.name}</span>
          <span className="text-right">
            <span className="block font-mono text-sm">{player.score}</span>
            {showSession ? (
              <span className="block font-mono text-micro text-white/40">
                {player.sessionScore} total
              </span>
            ) : null}
          </span>
        </li>
      ))}
    </ol>
  );
}
function PlayerMessage({ title, detail }: { title: string; detail: string }) {
  return (
    <main
      id="main"
      className="things-game things-game--night flex items-center justify-center px-6 text-center text-white"
    >
      <div>
        <h1 className="font-serif text-5xl font-semibold">{title}</h1>
        <p className="mt-4 font-serif text-lg text-white/60">{detail}</p>
        <GameNavigationLinks gamePath="/things/spelling-party" />
      </div>
    </main>
  );
}
