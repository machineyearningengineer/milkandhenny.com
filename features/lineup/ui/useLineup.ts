import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";

import {
  claimLineupSlotFn,
  editLineupFn,
  getMyLineupLinkFn,
  issueLineupLinkFn,
  openLineupLinkFn,
} from "../lineup.functions";
import { lineupBoardQuery } from "../lineup.queries";
import {
  LINEUP_EDIT_FRAGMENT,
  LINEUP_SHORT_PATH,
  withSongPlaced,
  type SlotEdit,
  type LineupAction,
  type LineupBoard,
} from "../types";

const REFRESH_MS = 10_000;
const NOTICE_MS = 6_000;
const OFFLINE = "That didn’t save. Check your connection and try again.";

export type Notice = { tone: "good" | "bad"; text: string; undo?: SlotEdit };
type Reply = { ok: boolean; board: LineupBoard | null; message?: string };

const editLink = (token: string) =>
  `${window.location.origin}${LINEUP_SHORT_PATH}#${LINEUP_EDIT_FRAGMENT}${token}`;

/** The board, kept fresh while it is on screen, and every change someone can make to it. */
export function useLineup(paused: boolean) {
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const pending = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const { data: board } = useSuspenseQuery({
    ...lineupBoardQuery,
    // A refresh mid-drag or mid-save would move rows under someone's finger.
    refetchInterval: paused || saving ? false : REFRESH_MS,
  });

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  /**
   * Sends changes one after another. A preview shows at once, and only the last reply is drawn, so
   * an earlier reply cannot undo a change that is still on its way.
   */
  const send = useCallback(
    <T extends Reply>(request: () => Promise<T>, preview?: LineupBoard): Promise<T | null> => {
      const { queryKey } = lineupBoardQuery;
      pending.current += 1;
      setSaving(true);
      setNotice(null);
      // Cancelling a refresh puts its old board back, so the preview has to follow it.
      const previewed = queryClient.cancelQueries({ queryKey }).then(() => {
        if (preview) queryClient.setQueryData(queryKey, preview);
      });
      const run = async () => {
        let reply: T | null = null;
        await previewed;
        try {
          reply = await request();
          if (!reply.ok) setNotice({ tone: "bad", text: reply.message ?? OFFLINE });
        } catch {
          setNotice({ tone: "bad", text: OFFLINE });
        }
        pending.current -= 1;
        if (pending.current === 0) {
          setSaving(false);
          if (reply?.board) queryClient.setQueryData(queryKey, reply.board);
          // The change may or may not have landed, so ask rather than guess.
          else void queryClient.invalidateQueries({ queryKey });
        }
        return reply;
      };
      const result = queue.current.then(run);
      queue.current = result;
      return result;
    },
    [queryClient],
  );

  const edit = useCallback(
    async (action: LineupAction, done?: string) => {
      const current = queryClient.getQueryData(lineupBoardQuery.queryKey);
      const preview =
        current && action.type === "place-song"
          ? withSongPlaced(current, action.songId, action, action.fromSlotId ?? null)
          : current && action.type === "return-song"
            ? withSongPlaced(current, action.songId, null, action.slotId)
            : undefined;
      const reply = await send(() => editLineupFn({ data: { action } }), preview);
      // Wait for the last change in a quick run, so “added” means everything is saved.
      if (reply?.ok && done && pending.current === 0) {
        const currentSlot = reply.board?.slots.find(
          (slot) => action.type === "edit-detail" && slot.id === action.slotId,
        );
        const undo =
          action.type === "edit-detail" &&
          currentSlot &&
          (action.field !== "djName" || action.before)
            ? { ...action, before: currentSlot[action.field] ?? "", value: action.before }
            : undefined;
        setNotice({ tone: "good", text: done, undo });
      }
      return reply?.ok === true;
    },
    [queryClient, send],
  );

  const claim = useCallback(
    async (slotId: string, name: string, vibe: string) => {
      const reply = await send(() => claimLineupSlotFn({ data: { slotId, name, vibe } }));
      return reply?.ok ? editLink(reply.token) : null;
    },
    [send],
  );
  const myLink = useCallback(async () => {
    const reply = await send(() => getMyLineupLinkFn());
    return reply?.ok ? editLink(reply.token) : null;
  }, [send]);
  const issueLink = useCallback(
    async (slotId: string) => {
      const reply = await send(() => issueLineupLinkFn({ data: { slotId } }));
      return reply?.ok ? editLink(reply.token) : null;
    },
    [send],
  );

  /** Opening a private link stores its key in a cookie, then takes it out of the address bar. */
  useEffect(() => {
    const open = () => {
      const fragment = window.location.hash.slice(1);
      if (!fragment.startsWith(LINEUP_EDIT_FRAGMENT)) return;
      const token = fragment.slice(LINEUP_EDIT_FRAGMENT.length);
      window.history.replaceState(window.history.state, "", window.location.pathname);
      void send(() => openLineupLinkFn({ data: { token } })).then((reply) => {
        if (reply?.ok) setNotice({ tone: "good", text: "You can edit your slot on this device." });
      });
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, [send]);

  return { board, saving, notice, edit, claim, myLink, issueLink };
}
