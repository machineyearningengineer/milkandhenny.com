import { useCallback, useEffect, useRef, useState } from "react";
import type { MultiplayerConnectionState } from "./multiplayer";
import {
  isMultiplayerServerMessage,
  isTerminalMultiplayerSocketClose,
  MULTIPLAYER_REALTIME_LIMITS,
  MULTIPLAYER_SOCKET_CLOSE,
  type MultiplayerClientControlMessage,
} from "./multiplayer-realtime";

export type MultiplayerWakeSocketState = MultiplayerConnectionState;

interface MultiplayerWakeSocketInput {
  path: string;
  hello: Record<string, string | undefined> | null;
  onWake: () => void;
  /** Receives feature-owned cosmetic messages after JSON parsing. */
  onMessage?: (message: unknown) => void;
  onTerminal?: (reason: "removed" | "room_closed" | "session_ended") => void;
}

/** Advisory wake-up transport. Durable commands and snapshots remain authoritative over HTTPS. */
export function useMultiplayerWakeSocket(input: MultiplayerWakeSocketInput) {
  const [state, setState] = useState<MultiplayerWakeSocketState>("reconnecting");
  const socketRef = useRef<WebSocket | null>(null);
  const wakeRef = useRef(input.onWake);
  const messageRef = useRef(input.onMessage);
  const terminalRef = useRef(input.onTerminal);
  useEffect(() => {
    wakeRef.current = input.onWake;
  }, [input.onWake]);
  useEffect(() => {
    messageRef.current = input.onMessage;
  }, [input.onMessage]);
  useEffect(() => {
    terminalRef.current = input.onTerminal;
  }, [input.onTerminal]);
  const helloJson = input.hello ? JSON.stringify({ type: "hello", ...input.hello }) : "";

  useEffect(() => {
    if (!helloJson) {
      setState("offline");
      return;
    }
    let active = true;
    let attempt = 0;
    let socket: WebSocket | null = null;
    let retryTimer: number | null = null;
    let heartbeatTimer: number | null = null;
    let heartbeatTimeout: number | null = null;
    let suspended = false;

    const clearTimers = () => {
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer);
      if (heartbeatTimeout !== null) window.clearTimeout(heartbeatTimeout);
      retryTimer = null;
      heartbeatTimer = null;
      heartbeatTimeout = null;
    };
    const send = (target: WebSocket, message: MultiplayerClientControlMessage) => {
      if (target.readyState === WebSocket.OPEN) target.send(JSON.stringify(message));
    };
    const scheduleReconnect = (connect: () => void) => {
      if (suspended || document.visibilityState === "hidden") return;
      if (!navigator.onLine) {
        setState("offline");
        return;
      }
      setState("reconnecting");
      const delay = Math.min(
        MULTIPLAYER_REALTIME_LIMITS.maxReconnectDelayMs,
        MULTIPLAYER_REALTIME_LIMITS.initialReconnectDelayMs * 2 ** attempt,
      );
      attempt += 1;
      retryTimer = window.setTimeout(connect, delay + Math.random() * 250);
    };

    const connect = () => {
      if (!active || suspended || document.visibilityState === "hidden") return;
      if (!navigator.onLine) {
        setState("offline");
        return;
      }
      if (socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING)
        return;
      setState("reconnecting");
      const protocol = location.protocol === "https:" ? "wss:" : "ws:";
      const nextSocket = new WebSocket(`${protocol}//${location.host}${input.path}`);
      socket = nextSocket;
      socketRef.current = nextSocket;
      nextSocket.onopen = () => {
        if (socket !== nextSocket) return;
        const hello = JSON.parse(helloJson) as Record<string, unknown>;
        nextSocket.send(JSON.stringify({ ...hello, reconnect: attempt > 0 ? "1" : undefined }));
        heartbeatTimer = window.setInterval(() => {
          if (nextSocket.readyState !== WebSocket.OPEN) return;
          send(nextSocket, { type: "ping" });
          if (heartbeatTimeout !== null) window.clearTimeout(heartbeatTimeout);
          heartbeatTimeout = window.setTimeout(
            () => nextSocket.close(MULTIPLAYER_SOCKET_CLOSE.heartbeatTimeout, "heartbeat timeout"),
            MULTIPLAYER_REALTIME_LIMITS.heartbeatTimeoutMs,
          );
        }, MULTIPLAYER_REALTIME_LIMITS.heartbeatIntervalMs);
      };
      nextSocket.onmessage = (event) => {
        if (socket !== nextSocket) return;
        let message: unknown;
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return;
        }
        messageRef.current?.(message);
        if (!isMultiplayerServerMessage(message)) return;
        if (message.type === "pong" && heartbeatTimeout !== null) {
          window.clearTimeout(heartbeatTimeout);
          heartbeatTimeout = null;
        } else if (message.type === "ready") {
          attempt = 0;
          setState("connected");
          wakeRef.current();
        } else if (message.type === "wake") {
          wakeRef.current();
        } else if (message.type === "terminal") {
          setState("offline");
          terminalRef.current?.(message.reason);
        }
      };
      nextSocket.onclose = (event) => {
        if (socket !== nextSocket) return;
        socket = null;
        if (socketRef.current === nextSocket) socketRef.current = null;
        clearTimers();
        if (!active || suspended) return;
        if (isTerminalMultiplayerSocketClose(event.code)) {
          setState("offline");
          return;
        }
        scheduleReconnect(connect);
      };
    };

    const pause = () => {
      suspended = true;
      clearTimers();
      const current = socket;
      socket = null;
      if (socketRef.current === current) socketRef.current = null;
      if (current && current.readyState < WebSocket.CLOSING) {
        current.close(MULTIPLAYER_SOCKET_CLOSE.normal, "tab hidden");
      }
      setState("offline");
    };
    const resume = () => {
      if (document.visibilityState === "hidden") return pause();
      suspended = false;
      connect();
    };
    const markOffline = () => {
      clearTimers();
      setState("offline");
      const current = socket;
      socket = null;
      if (socketRef.current === current) socketRef.current = null;
      if (current && current.readyState < WebSocket.CLOSING)
        current.close(MULTIPLAYER_SOCKET_CLOSE.normal, "network offline");
    };
    resume();
    window.addEventListener("online", resume);
    window.addEventListener("offline", markOffline);
    document.addEventListener("visibilitychange", resume);
    return () => {
      active = false;
      clearTimers();
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", markOffline);
      document.removeEventListener("visibilitychange", resume);
      const current = socket;
      socket = null;
      if (socketRef.current === current) socketRef.current = null;
      current?.close(MULTIPLAYER_SOCKET_CLOSE.normal, "leaving");
    };
  }, [helloJson, input.path]);

  /** Returns whether the hint was sent; it is dropped while the socket is not open. */
  const notify = useCallback(() => {
    const socket = socketRef.current;
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify({ type: "changed" } satisfies MultiplayerClientControlMessage));
    return true;
  }, []);
  const sendEphemeral = useCallback((message: Record<string, unknown>) => {
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }, []);
  return { state, notify, sendEphemeral };
}
