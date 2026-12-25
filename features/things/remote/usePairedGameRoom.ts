import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  closePairedGameRoomFn,
  createPairedGameRoomFn,
  disconnectPairedGameJudgeFn,
  syncPairedGamePlayerFn,
} from "./paired-game-room.functions";
import type {
  RemoteCommand,
  RemoteCommandReceipt,
  RemoteGameKind,
  RemoteGameSetup,
  RemoteGameSnapshot,
  RemotePlayerSession,
  PairedGameRoomCredentials,
  RemoteSyncedSnapshot,
} from "./types";
import { useRemoteSocket } from "./useRemoteSocket";
import { useRetryAfterFailure } from "./useRetryAfterFailure";
import { remoteBrowserKeys } from "./remote-keys";
import { useRoomReconciler } from "../shared/useRoomReconciler";
import { buildPairedGameJudgeInviteUrl, pairedGameJudgeFragment } from "./paired-game-invite";
import { PAIRED_GAME_SAFETY_SYNC_INTERVAL_MS } from "./paired-game-timing";

interface PlayerRoom {
  roomId: string;
  playerToken: string;
  connectionEpoch: string;
  judgeToken?: string;
  expiresAt: number;
}

function storageKey(game: RemoteGameKind) {
  return remoteBrowserKeys.hostSession(game);
}

function playerRoom(value: PairedGameRoomCredentials | RemotePlayerSession): PlayerRoom {
  return {
    roomId: value.roomId,
    playerToken: value.playerToken,
    connectionEpoch: "connectionEpoch" in value ? value.connectionEpoch : crypto.randomUUID(),
    judgeToken: "judgeToken" in value ? value.judgeToken : undefined,
    expiresAt: value.expiresAt,
  };
}

export function usePairedGameRoom(
  game: RemoteGameKind,
  setup: RemoteGameSetup,
  snapshot: RemoteGameSnapshot,
  onCommand: (command: RemoteCommand) => void,
  initialSession?: RemotePlayerSession,
) {
  const navigate = useNavigate();
  const [room, setRoom] = useState<PlayerRoom | null>(() =>
    initialSession ? playerRoom(initialSession) : null,
  );
  const [judgeConnected, setJudgeConnected] = useState(false);
  const [failedSyncs, setFailedSyncs] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const snapshotRef = useRef(snapshot);
  const commandRef = useRef(onCommand);
  const lastCommandSequenceRef = useRef(0);
  const processedCommands = useRef(new Set<string>());
  const decidedItemsRef = useRef(new Set<string>());
  const receiptsRef = useRef<RemoteCommandReceipt[]>([]);
  const connectionEpochRef = useRef(room?.connectionEpoch ?? crypto.randomUUID());
  const roundIdRef = useRef<string | null>(null);
  const lastSyncedPhaseRef = useRef<RemoteGameSnapshot["phase"] | null>(null);
  const lastRevisionSignatureRef = useRef("");
  // The room keeps the highest revision it has seen, so a refreshed page must not restart at zero.
  const revisionRef = useRef(Date.now());
  const notifiedRevisionRef = useRef<number | null>(null);
  const syncNowRef = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    snapshotRef.current = snapshot;
    commandRef.current = onCommand;
  });

  const syncedSnapshot = useCallback((): RemoteSyncedSnapshot => {
    const current = snapshotRef.current;
    if (current.phase === "setup") roundIdRef.current = null;
    else if (
      !roundIdRef.current ||
      (current.phase === "countdown" && lastSyncedPhaseRef.current !== "countdown")
    ) {
      roundIdRef.current = crypto.randomUUID();
      decidedItemsRef.current.clear();
    }
    lastSyncedPhaseRef.current = current.phase;
    const itemId =
      current.phase === "playing" && current.itemKey && roundIdRef.current
        ? `${roundIdRef.current}:${current.itemKey}`
        : null;
    const signature = JSON.stringify({
      ...current,
      updatedAt: 0,
      roundId: roundIdRef.current,
      itemId,
      commandReceipts: receiptsRef.current,
    });
    if (signature !== lastRevisionSignatureRef.current) {
      lastRevisionSignatureRef.current = signature;
      revisionRef.current += 1;
    }
    return {
      ...current,
      roundId: roundIdRef.current,
      itemId,
      revision: revisionRef.current,
      connectionEpoch: connectionEpochRef.current,
      commandReceipts: receiptsRef.current,
    };
  }, []);

  const { state: transportState, notify: notifySocket } = useRemoteSocket({
    roomId: room?.roomId ?? null,
    role: "player",
    token: room?.playerToken ?? null,
    onWake: () => {
      void syncNowRef.current?.();
    },
  });

  // The judge may have missed a hint around a dropped connection, so a new one always sends again.
  useEffect(() => {
    notifiedRevisionRef.current = null;
  }, [transportState]);

  useEffect(() => {
    if (initialSession) return;
    try {
      const raw = sessionStorage.getItem(storageKey(game));
      const stored: unknown = JSON.parse(raw ?? "null");
      if (!stored || typeof stored !== "object") return;
      const value = stored as Partial<PlayerRoom>;
      if (
        typeof value.roomId === "string" &&
        typeof value.playerToken === "string" &&
        typeof value.expiresAt === "number" &&
        value.expiresAt > Date.now()
      ) {
        if (typeof value.connectionEpoch !== "string") value.connectionEpoch = crypto.randomUUID();
        setRoom(value as PlayerRoom);
      }
    } catch {
      sessionStorage.removeItem(storageKey(game));
    }
  }, [game, initialSession]);

  useEffect(() => {
    if (!room || initialSession) return;
    connectionEpochRef.current = room.connectionEpoch;
    sessionStorage.setItem(storageKey(game), JSON.stringify(room));
  }, [game, initialSession, room]);

  const createRoom = useCallback(async () => {
    if (room || syncing) return null;
    setSyncing(true);
    setMessage(null);
    try {
      const credentials = await createPairedGameRoomFn({ data: { creatorRole: "player", setup } });
      setRoom(playerRoom(credentials));
      setMessage("Judge invite ready.");
      return credentials;
    } catch {
      setMessage("Could not start remote judging. You can still play normally.");
      return null;
    } finally {
      setSyncing(false);
    }
  }, [room, setup, syncing]);

  const createJudgeRoom = useCallback(async () => {
    if (syncing) return null;
    setSyncing(true);
    setMessage(null);
    try {
      const credentials = await createPairedGameRoomFn({ data: { creatorRole: "judge", setup } });
      await navigate({
        to: "/things/judge/$roomId",
        params: { roomId: credentials.roomId },
        hash: pairedGameJudgeFragment({
          judgeToken: credentials.judgeToken,
          playerToken: credentials.playerToken,
          game,
        }),
      });
      return credentials;
    } catch {
      setMessage("Could not make the player invite. Check your connection and try again.");
      return null;
    } finally {
      setSyncing(false);
    }
  }, [game, navigate, setup, syncing]);

  // Rotating the judge token on the server is what actually evicts the current judge; keeping the
  // new one here means the host can hand out a fresh invite straight away.
  const disconnectJudge = useCallback(async () => {
    const current = room;
    if (!current || syncing) return;
    setSyncing(true);
    try {
      const result = await disconnectPairedGameJudgeFn({
        data: { roomId: current.roomId, playerToken: current.playerToken },
      });
      if (!result.ok) {
        setMessage("Could not disconnect the judge. Try once more.");
        return;
      }
      setRoom({ ...current, judgeToken: result.judgeToken });
      setJudgeConnected(false);
      setMessage("Judge disconnected. Share the new invite when you want another.");
    } catch {
      setMessage("Could not disconnect the judge. Check your connection.");
    } finally {
      setSyncing(false);
    }
  }, [room, syncing]);

  const closeRoom = useCallback(async () => {
    const current = room;
    if (syncing) return;
    setSyncing(true);
    setRoom(null);
    setJudgeConnected(false);
    lastCommandSequenceRef.current = 0;
    processedCommands.current.clear();
    decidedItemsRef.current.clear();
    receiptsRef.current = [];
    if (initialSession) {
      const roomId = current?.roomId ?? initialSession.roomId;
      sessionStorage.removeItem(remoteBrowserKeys.playerSession(roomId));
    } else {
      sessionStorage.removeItem(storageKey(game));
    }
    if (!current) {
      setSyncing(false);
      return;
    }
    try {
      await closePairedGameRoomFn({
        data: { roomId: current.roomId, role: "player", token: current.playerToken },
      });
      setMessage("Remote judging ended. Your game stays on this phone.");
    } catch {
      // Rooms expire automatically; local play must not depend on cleanup.
    } finally {
      setSyncing(false);
    }
  }, [game, initialSession, room, syncing]);

  const reconcile = useCallback(
    async (isCurrent: () => boolean) => {
      if (!room) return;
      try {
        const currentSnapshot = syncedSnapshot();
        const result = await syncPairedGamePlayerFn({
          data: {
            roomId: room.roomId,
            playerToken: room.playerToken,
            snapshot: currentSnapshot,
            lastCommandSequence: lastCommandSequenceRef.current,
          },
        });
        if (!isCurrent()) return;
        setFailedSyncs(0);
        if (!result.ok) {
          setMessage(result.error ?? "Remote room ended. Local play continues.");
          setRoom(null);
          setJudgeConnected(false);
          if (initialSession)
            sessionStorage.removeItem(remoteBrowserKeys.playerSession(initialSession.roomId));
          else sessionStorage.removeItem(storageKey(game));
          return;
        }
        setJudgeConnected(result.judgeConnected);
        let received = false;
        for (const command of result.commands) {
          lastCommandSequenceRef.current = Math.max(
            lastCommandSequenceRef.current,
            command.sequence,
          );
          if (processedCommands.current.has(command.id)) continue;
          processedCommands.current.add(command.id);
          const latest = syncedSnapshot();
          const isDecision =
            command.type === "correct" ||
            command.type === "incorrect" ||
            command.type === "pass" ||
            command.type === "skip";
          let receipt: RemoteCommandReceipt;
          if (latest.roundId !== command.roundId) {
            receipt = {
              commandId: command.id,
              sequence: command.sequence,
              status: "rejected",
              reason: "stale_round",
            };
          } else if (
            (command.type !== "amend" &&
              command.type !== "play_again" &&
              latest.itemId !== command.itemId) ||
            (isDecision && latest.transitioning)
          ) {
            receipt = {
              commandId: command.id,
              sequence: command.sequence,
              status: "rejected",
              reason: "stale_item",
            };
          } else if (command.type === "play_again" && latest.phase !== "results") {
            receipt = {
              commandId: command.id,
              sequence: command.sequence,
              status: "rejected",
              reason: "round_not_complete",
            };
          } else if (
            isDecision &&
            (latest.decisionGraceEndsAt ?? latest.decisionClosesAt) &&
            command.receivedAt > (latest.decisionGraceEndsAt ?? latest.decisionClosesAt)!
          ) {
            receipt = {
              commandId: command.id,
              sequence: command.sequence,
              status: "rejected",
              reason: "decision_closed",
            };
          } else if (isDecision && decidedItemsRef.current.has(command.itemId)) {
            receipt = {
              commandId: command.id,
              sequence: command.sequence,
              status: "rejected",
              reason: "already_decided",
            };
          } else {
            commandRef.current(command);
            if (isDecision) decidedItemsRef.current.add(command.itemId);
            receipt = { commandId: command.id, sequence: command.sequence, status: "applied" };
          }
          receiptsRef.current = [
            ...receiptsRef.current.filter(({ commandId }) => commandId !== command.id),
            receipt,
          ].slice(-20);
          received = true;
        }
        if (processedCommands.current.size > 500) {
          processedCommands.current = new Set([...processedCommands.current].slice(-250));
        }
        // The hint wakes this page too, so sending one after every sync would never stop.
        if (currentSnapshot.revision !== notifiedRevisionRef.current && notifySocket())
          notifiedRevisionRef.current = currentSnapshot.revision;
        if (received) void syncNowRef.current?.();
      } catch {
        if (isCurrent()) {
          setJudgeConnected(false);
          setFailedSyncs((count) => count + 1);
          setMessage("Judge reconnecting. Your game keeps working.");
        }
      }
    },
    [game, initialSession, notifySocket, room, syncedSnapshot],
  );

  const reconcileNow = useRoomReconciler({
    enabled: Boolean(room),
    intervalMs: PAIRED_GAME_SAFETY_SYNC_INTERVAL_MS,
    roomKey: room ? `${room.roomId}:${room.connectionEpoch}` : null,
    reconcile,
  });
  useRetryAfterFailure(failedSyncs, reconcileNow);
  useEffect(() => {
    syncNowRef.current = reconcileNow;
    return () => {
      syncNowRef.current = null;
    };
  }, [reconcileNow]);

  const snapshotSignature = JSON.stringify({ ...snapshot, updatedAt: 0 });
  useEffect(() => {
    if (room) void syncNowRef.current?.();
  }, [room, snapshotSignature]);

  const inviteUrl =
    room?.judgeToken && typeof window !== "undefined"
      ? buildPairedGameJudgeInviteUrl(window.location.origin, room.roomId, {
          judgeToken: room.judgeToken,
        })
      : null;
  const syncNow = useCallback(() => syncNowRef.current?.() ?? Promise.resolve(), []);

  return {
    room,
    inviteUrl,
    judgeConnected,
    transportState,
    syncing,
    message,
    createRoom,
    createJudgeRoom,
    closeRoom,
    disconnectJudge,
    syncNow,
    setMessage,
  };
}
