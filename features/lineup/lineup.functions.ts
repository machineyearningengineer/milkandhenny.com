import { createServerFn } from "@tanstack/react-start";
import { getCookie, getRequest, setCookie } from "@tanstack/react-start/server";

import { getAdminWorkspaceAccess, getClientIp } from "@/features/auth/auth.server";
import { reserveRateLimit } from "@/lib/platform/rate-limit.server";
import {
  LineupError,
  claimLineupSlot,
  editLineup,
  getLineupBoard,
  hashLineupToken,
  isLineupToken,
  issueLineupLink,
  type LineupViewer,
} from "./lineup.server";
import type { LineupAction, LineupBoard, LineupLinkResult, LineupResult } from "./types";

/** The DJ's edit key. httpOnly, so the page itself only ever learns which slot it opens. */
const COOKIE = "mah-lineup-dj";
const COOKIE_MAX_AGE_SECONDS = 90 * 24 * 60 * 60;

async function currentViewer(): Promise<LineupViewer> {
  const access = await getAdminWorkspaceAccess(getRequest());
  const token = getCookie(COOKIE);
  return {
    owner: access.ok && access.permissions.manageEvents,
    token: isLineupToken(token) ? token : null,
  };
}

function rememberToken(token: string) {
  setCookie(COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: COOKIE_MAX_AGE_SECONDS,
  });
}

async function reserve(
  name: string,
  identity: string,
  limit: number,
  windowSeconds: number,
  globalLimit?: number,
) {
  const decision = await reserveRateLimit({ name, identity, limit, windowSeconds, globalLimit });
  if (!decision.backendAvailable && !decision.allowed) {
    throw new LineupError("The line-up can’t save right now. Try again shortly.");
  }
  if (!decision.allowed) throw new LineupError("That’s a lot of changes. Try again shortly.");
}

/** Turns a refusal into a message with the current board, so the page can catch up. */
async function refusal(error: unknown, viewer: LineupViewer) {
  if (!(error instanceof LineupError)) throw error;
  const board: LineupBoard | null = await getLineupBoard(viewer).catch(() => null);
  return { ok: false as const, message: error.message, board };
}

export const getLineupBoardFn = createServerFn({ method: "GET" }).handler(async () =>
  getLineupBoard(await currentViewer()),
);

export const claimLineupSlotFn = createServerFn({ method: "POST" })
  .validator((data: { slotId: string; name: string; vibe: string }) => data)
  .handler(async ({ data }): Promise<LineupLinkResult> => {
    const viewer = await currentViewer();
    try {
      await reserve("lineup-claim", getClientIp(getRequest()), 20, 60 * 60, 100);
      const claimed = await claimLineupSlot(viewer, data);
      rememberToken(claimed.token);
      return { ok: true, ...claimed };
    } catch (error) {
      return refusal(error, viewer);
    }
  });

export const editLineupFn = createServerFn({ method: "POST" })
  .validator((data: { action: LineupAction }) => data)
  .handler(async ({ data }): Promise<LineupResult> => {
    const viewer = await currentViewer();
    try {
      if (!viewer.owner) {
        const identity = viewer.token ? hashLineupToken(viewer.token) : getClientIp(getRequest());
        await reserve("lineup-edit", identity, 300, 10 * 60, 3_000);
      }
      return { ok: true, board: await editLineup(viewer, data.action) };
    } catch (error) {
      return refusal(error, viewer);
    }
  });

/** Opens a private edit link on this device. */
export const openLineupLinkFn = createServerFn({ method: "POST" })
  .validator((data: { token: string }) => data)
  .handler(async ({ data }): Promise<LineupResult> => {
    const viewer = await currentViewer();
    try {
      await reserve("lineup-link", getClientIp(getRequest()), 60, 60 * 60, 600);
      const board = isLineupToken(data.token)
        ? await getLineupBoard({ ...viewer, token: data.token })
        : null;
      if (!board?.viewer.slotId) {
        throw new LineupError("That edit link no longer works. Ask Abel for a new one.");
      }
      rememberToken(data.token);
      return { ok: true, board };
    } catch (error) {
      return refusal(error, viewer);
    }
  });

/** Shows a DJ their own link again, to open on another device. */
export const getMyLineupLinkFn = createServerFn({ method: "POST" }).handler(
  async (): Promise<LineupLinkResult> => {
    const viewer = await currentViewer();
    const board = await getLineupBoard(viewer);
    return viewer.token && board.viewer.slotId
      ? { ok: true, board, token: viewer.token }
      : { ok: false, board, message: "This browser has no slot to share." };
  },
);

export const issueLineupLinkFn = createServerFn({ method: "POST" })
  .validator((data: { slotId: string }) => data)
  .handler(async ({ data }): Promise<LineupLinkResult> => {
    const viewer = await currentViewer();
    try {
      return { ok: true, ...(await issueLineupLink(viewer, data.slotId)) };
    } catch (error) {
      return refusal(error, viewer);
    }
  });
