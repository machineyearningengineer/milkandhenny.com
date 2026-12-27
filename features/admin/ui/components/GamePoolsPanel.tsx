import { SITE_TIME_ZONE } from "@/lib/shared/config";
import { Disclosure, DisclosureSummary } from "@/components/Disclosure";
import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AppImage } from "@/components/AppImage";
import { AppSelect } from "@/components/AppSelect";
import { useQrCode } from "@/hooks/useQrCode";
import { useActionDialog } from "@/hooks/useActionDialog";
import {
  eventLocalInputToIso,
  isoToEventLocalInput,
} from "@/features/event-operations/night-schedule";
import { GAME_POOL_DEFAULTS } from "@/features/things/pool/presets";
import {
  recommendedGamePoolSettingsBundle,
  type GamePoolSettingsBundle,
} from "@/features/things/pool/preset-bundle";
import { gameSettingsDocument, type GameSettings } from "@/features/things/shared/game-settings";
import type {
  GamePoolEntrance,
  GamePoolGame,
  GamePoolNameVisibility,
} from "@/features/things/pool/types";
import { GamePoolSettingsTransfer } from "./GamePoolSettingsTransfer";
import { adminGamePoolsQuery } from "@/features/things/pool/admin.queries";
import { InlineEdit } from "./InlineEdit";
import { AdminStatus, adminToneForStatus, type AdminStatusTone } from "./AdminStatus";
import { AdminLoadError, AdminLoading } from "./AdminLoadState";

type AuthFetch = (url: string, options?: RequestInit) => Promise<Response>;
const EMPTY_ENTRANCES: GamePoolEntrance[] = [];

function editableEntrance(entrance: GamePoolEntrance): GamePoolEntrance {
  return entrance.run
    ? {
        ...entrance,
        gameSettings: entrance.run.gameSettings,
        targetSize: entrance.run.targetSize,
        autoJoin: entrance.run.autoJoin,
        allowRoomChoice: entrance.run.allowRoomChoice,
        allowNewRooms: entrance.run.allowNewRooms,
        nameVisibility: entrance.run.nameVisibility,
      }
    : entrance;
}

function EntranceQr({ entrance }: { entrance: GamePoolEntrance }) {
  const [origin, setOrigin] = useState("");
  const [copyMessage, setCopyMessage] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const url = origin ? `${origin}/play/${entrance.token}` : "";
  const { dataUrl, failed } = useQrCode(url || null, 320);
  return (
    <div>
      {dataUrl ? (
        <AppImage
          src={dataUrl}
          alt={`QR code for ${entrance.label}`}
          width={320}
          height={320}
          className="size-56 rounded bg-white p-2"
        />
      ) : null}
      {failed ? (
        <p className="font-mono text-xs theme-muted">
          The QR couldn't be made. Copy the link instead.
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-4">
        <button
          type="button"
          disabled={!url}
          onClick={() => {
            if (!navigator.clipboard) {
              setCopyMessage("Copying doesn't work here. Download the QR instead.");
              return;
            }
            void navigator.clipboard
              .writeText(url)
              .then(() => setCopyMessage("Link copied."))
              .catch(() => setCopyMessage("That didn't copy. Download the QR instead."));
          }}
          className="min-h-11 font-mono text-xs underline disabled:opacity-40"
        >
          copy link
        </button>
        {dataUrl ? (
          <a
            download={`${entrance.label.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-qr.png`}
            href={dataUrl}
            className="inline-flex min-h-11 items-center font-mono text-xs underline"
          >
            download QR
          </a>
        ) : null}
      </div>
      {copyMessage ? (
        <p className="mt-2 font-mono text-xs" role="status">
          <AdminStatus tone={copyMessage === "Link copied." ? "positive" : "danger"}>
            {copyMessage}
          </AdminStatus>
        </p>
      ) : null}
    </div>
  );
}

function GameSettingsFields({
  settings,
  onChange,
}: {
  settings: GameSettings;
  onChange: (settings: GameSettings) => void;
}) {
  const numberField = (
    label: string,
    value: number,
    minimum: number,
    maximum: number,
    update: (value: number) => void,
  ) => (
    <label className="font-mono text-xs theme-muted">
      {label}
      <input
        type="number"
        min={minimum}
        max={maximum}
        value={value}
        onChange={(event) => update(Number(event.target.value))}
        className="mt-1 min-h-11 w-full border-b theme-border bg-transparent font-mono text-sm text-[var(--foreground)]"
      />
    </label>
  );
  if (settings.game === "same-brain")
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        {numberField("rounds", settings.rounds, 3, 20, (rounds) =>
          onChange({ ...settings, rounds }),
        )}
        <PoolCheck
          label="say answers aloud"
          checked={settings.sayItAloud}
          onChange={(sayItAloud) => onChange({ ...settings, sayItAloud })}
        />
        <PoolCheck
          label="eliminate the odd one"
          checked={settings.eliminateOddOne}
          onChange={(eliminateOddOne) => onChange({ ...settings, eliminateOddOne })}
        />
        <PoolCheck
          label="show answer names"
          checked={settings.revealAuthors}
          onChange={(revealAuthors) => onChange({ ...settings, revealAuthors })}
        />
      </div>
    );
  if (settings.game === "liars")
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="font-mono text-xs theme-muted">
          mode
          <AppSelect
            value={settings.mode}
            onValueChange={(value) =>
              onChange({
                ...settings,
                mode: value === "imposter" ? "imposter" : "mafia",
              })
            }
            options={[
              { value: "mafia", label: "mafia" },
              { value: "imposter", label: "imposter" },
            ]}
            tone="theme"
            variant="field"
            ariaLabel="Mode"
            className="mt-2"
          />
        </label>
        <PoolCheck
          label="first-game rules"
          checked={settings.firstGame}
          onChange={(firstGame) => onChange({ ...settings, firstGame })}
        />
        <PoolCheck
          label="blind imposters"
          checked={settings.blindImposters}
          onChange={(blindImposters) => onChange({ ...settings, blindImposters })}
        />
        <PoolCheck
          label="shared word board"
          checked={settings.wordBoard}
          onChange={(wordBoard) => onChange({ ...settings, wordBoard })}
        />
      </div>
    );
  if (settings.game === "centre")
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        {numberField("difficulty", settings.difficulty, 1, 5, (value) =>
          onChange({
            ...settings,
            difficulty: Math.max(1, Math.min(5, value)) as 1 | 2 | 3 | 4 | 5,
          }),
        )}
        <PoolCheck
          label="delayed rival dots"
          checked={settings.delayedRivals}
          onChange={(delayedRivals) => onChange({ ...settings, delayedRivals })}
        />
      </div>
    );
  if (settings.game === "twin")
    return (
      <div>
        {numberField("starting hand", settings.handSize, 3, 20, (handSize) =>
          onChange({ ...settings, handSize }),
        )}
      </div>
    );
  if (settings.game === "hot-and-cold")
    return (
      <div className="grid gap-4 sm:grid-cols-3">
        {numberField("rounds", settings.rounds, 1, 7, (rounds) =>
          onChange({ ...settings, rounds }),
        )}
        {numberField("guesses each", settings.guessesPerPlayer, 2, 10, (guessesPerPlayer) =>
          onChange({ ...settings, guessesPerPlayer }),
        )}
        <label className="font-mono text-xs theme-muted">
          seconds per turn
          <AppSelect
            value={settings.turnSeconds}
            onValueChange={(value) => onChange({ ...settings, turnSeconds: Number(value) })}
            options={[0, 10, 15, 20, 30].map((value) => ({
              value,
              label: value === 0 ? "no timer" : `${value} seconds`,
            }))}
            tone="theme"
            variant="field"
            ariaLabel="Seconds per turn"
            className="mt-2"
          />
        </label>
      </div>
    );
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {numberField("seconds to draw", settings.drawSeconds, 15, 90, (drawSeconds) =>
        onChange({ ...settings, drawSeconds }),
      )}
      {numberField("rounds", settings.roundTotal, 1, 12, (roundTotal) =>
        onChange({ ...settings, roundTotal }),
      )}
    </div>
  );
}

function PoolCheck({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex min-h-11 items-center gap-3 font-mono text-xs theme-muted">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      {label}
    </label>
  );
}

function PoolScheduleField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  return (
    <label className="font-mono text-xs theme-muted">
      {label}
      <input
        type="datetime-local"
        step={60}
        value={isoToEventLocalInput(value ?? undefined, SITE_TIME_ZONE)}
        onChange={(event) =>
          onChange(
            event.target.value ? eventLocalInputToIso(event.target.value, SITE_TIME_ZONE) : null,
          )
        }
        className="mt-1 min-h-11 w-full border-b theme-border bg-transparent text-[var(--foreground)]"
      />
    </label>
  );
}

export function GamePoolsPanel({
  expanded,
  onExpand,
  authFetch,
  onError,
  onStatus,
}: {
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  expanded?: string;
  onExpand: (id?: string) => void;
}) {
  const queryClient = useQueryClient();
  const poolsQuery = useQuery(adminGamePoolsQuery);
  const entrances = poolsQuery.data ?? EMPTY_ENTRANCES;
  const [busy, setBusy] = useState(false);
  const loading = poolsQuery.isFetching || busy;
  const loadError = poolsQuery.error?.message ?? null;
  const [game, setGame] = useState<GamePoolGame>("same-brain");
  const [duration, setDuration] = useState(240);
  const [adding, setAdding] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, GamePoolEntrance>>({});
  const [operatorLinks, setOperatorLinks] = useState<Record<string, string>>({});
  const { confirm, dialog } = useActionDialog();

  const refresh = useCallback(async () => {
    const result = await poolsQuery.refetch();
    if (result.error) onError(result.error.message);
  }, [onError, poolsQuery]);

  const createEntrance = async (bundle: GamePoolSettingsBundle, actionScope: string) => {
    setBusy(true);
    onError("");
    try {
      const actionStorageKey = `game-pool:create:${actionScope}:action-id`;
      const actionId = sessionStorage.getItem(actionStorageKey) ?? crypto.randomUUID();
      sessionStorage.setItem(actionStorageKey, actionId);
      const response = await authFetch("/api/admin/game-pools", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          game: bundle.game,
          label: bundle.label,
          gameSettings: bundle.gameSettings,
          targetSize: bundle.targetSize,
          autoJoin: bundle.admission.autoJoin,
          allowRoomChoice: bundle.admission.allowRoomChoice,
          allowNewRooms: bundle.admission.allowNewRooms,
          nameVisibility: bundle.admission.nameVisibility,
          actionId,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        entrance?: GamePoolEntrance;
        error?: string;
      };
      if (!response.ok) throw new Error(data.error || "The game couldn't be added");
      sessionStorage.removeItem(actionStorageKey);
      onStatus(`${bundle.label} added. Open it when you're ready`);
      await refresh();
      setAdding(false);
      if (data.entrance) onExpand(data.entrance.id);
    } catch (error) {
      onError(error instanceof Error ? error.message : "The game couldn't be added");
    } finally {
      setBusy(false);
    }
  };

  const create = () =>
    createEntrance(
      recommendedGamePoolSettingsBundle(game, GAME_POOL_DEFAULTS[game].label),
      "manual",
    );

  const createFromBundle = (bundle: GamePoolSettingsBundle) =>
    createEntrance(bundle, `bundle:${bundle.game}:${bundle.label}`);

  const applyBundle = (id: string, bundle: GamePoolSettingsBundle) => {
    setDrafts((current) => {
      const entrance = entrances.find((candidate) => candidate.id === id);
      const draft = current[id] ?? (entrance ? editableEntrance(entrance) : null);
      if (!draft || draft.game !== bundle.game) return current;
      return {
        ...current,
        [id]: {
          ...draft,
          label: bundle.label,
          targetSize: bundle.targetSize,
          autoJoin: bundle.admission.autoJoin,
          allowRoomChoice: bundle.admission.allowRoomChoice,
          allowNewRooms: bundle.admission.allowNewRooms,
          nameVisibility: bundle.admission.nameVisibility,
          gameSettings: bundle.gameSettings,
        },
      };
    });
  };

  const control = async (
    id: string,
    action: "open" | "pause" | "resume" | "close" | "close-room",
    roomId?: string,
  ) => {
    setBusy(true);
    onError("");
    try {
      const actionStorageKey = `game-pool:${id}:${action}:${roomId ?? "run"}:action-id`;
      const actionId = sessionStorage.getItem(actionStorageKey) ?? crypto.randomUUID();
      sessionStorage.setItem(actionStorageKey, actionId);
      const response = await authFetch(`/api/admin/game-pools/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, roomId, durationMinutes: duration, actionId }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        entrance?: GamePoolEntrance;
        error?: string;
      };
      if (!response.ok) throw new Error(data.error || "That didn't work");
      sessionStorage.removeItem(actionStorageKey);
      if (action === "open" && data.entrance?.operatorToken)
        setOperatorLinks((current) => ({
          ...current,
          [id]: `${window.location.origin}/organize/${data.entrance?.operatorToken}`,
        }));
      const name = entrances.find((entrance) => entrance.id === id)?.label ?? "Game";
      onStatus(
        {
          open: `${name} is open`,
          pause: `Nobody new can join ${name}`,
          resume: `${name} is open again`,
          close: `${name} is closed`,
          "close-room": "Nobody new can join that room",
        }[action],
      );
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : "That didn't work");
    } finally {
      setBusy(false);
    }
  };

  const save = async (id: string) => {
    const entrance = entrances.find((candidate) => candidate.id === id);
    const draft = drafts[id] ?? (entrance ? editableEntrance(entrance) : null);
    if (!draft) return;
    setBusy(true);
    onError("");
    try {
      const response = await authFetch(`/api/admin/game-pools/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          label: draft.label,
          gameSettings: draft.gameSettings,
          targetSize: draft.targetSize,
          autoJoin: draft.autoJoin,
          allowRoomChoice: draft.allowRoomChoice,
          allowNewRooms: draft.allowNewRooms,
          nameVisibility: draft.nameVisibility,
          scheduledOpenAt: draft.scheduledOpenAt,
          scheduledCloseAt: draft.scheduledCloseAt,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        entrance?: GamePoolEntrance;
        error?: string;
      };
      if (!response.ok) throw new Error(data.error || "That couldn't be saved");
      const savedEntrance = data.entrance;
      if (savedEntrance) {
        queryClient.setQueryData<GamePoolEntrance[]>(adminGamePoolsQuery.queryKey, (current) =>
          current?.map((entrance) => (entrance.id === id ? savedEntrance : entrance)),
        );
      }
      setDrafts((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      onStatus("Saved. Rooms already playing don't change");
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : "That couldn't be saved");
    } finally {
      setBusy(false);
    }
  };

  const rename = async (id: string, label: string) => {
    onError("");
    try {
      const response = await authFetch(`/api/admin/game-pools/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(data.error || "The name couldn't be saved");
      setDrafts((all) => (all[id] ? { ...all, [id]: { ...all[id], label } } : all));
      await refresh();
      onStatus(`Now called ${label}`);
    } catch (error) {
      onError(error instanceof Error ? error.message : "The name couldn't be saved");
    }
  };

  const makeDefault = async (id: string) => {
    setBusy(true);
    onError("");
    try {
      const response = await authFetch(`/api/admin/game-pools/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ isDefault: true }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(data.error || "That couldn't be changed");
      onStatus("This is now the one the website uses");
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : "That couldn't be changed");
    } finally {
      setBusy(false);
    }
  };

  const changeLink = async (id: string, change: { retire?: boolean; rotateToken?: boolean }) => {
    setBusy(true);
    onError("");
    try {
      const response = await authFetch(`/api/admin/game-pools/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(change),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(data.error || "That couldn't be changed");
      onStatus(change.rotateToken ? "The new QR is ready" : "Game removed");
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : "That couldn't be changed");
    } finally {
      setBusy(false);
    }
  };

  const chosen = entrances.find((entrance) => entrance.id === expanded);
  const current = entrances.filter((entrance) => !entrance.retiredAt);
  const removed = entrances.filter((entrance) => entrance.retiredAt);

  if (chosen) {
    const entrance = chosen;
    const draft = drafts[entrance.id] ?? editableEntrance(entrance);
    const run = entrance.run;
    const status = entranceStatus(entrance);
    return (
      <article aria-labelledby="game-heading" className="max-w-2xl">
        <button
          type="button"
          onClick={() => onExpand(undefined)}
          className="min-h-11 font-mono text-xs theme-muted hover:text-foreground"
        >
          ‹ all games
        </button>
        <h2 id="game-heading" className="font-serif text-3xl">
          {entrance.retiredAt ? (
            entrance.label
          ) : (
            <InlineEdit
              label="Name of this game"
              value={entrance.label}
              maxLength={80}
              onSave={(label) => rename(entrance.id, label)}
            />
          )}
        </h2>
        <p className="mt-1 font-mono text-xs">
          <AdminStatus tone={status.tone}>{status.text}</AdminStatus>
        </p>
        {entrance.retiredAt ? null : (
          <>
            {run ? null : (
              <div
                role="group"
                aria-label="Close by itself after"
                className="mt-3 flex flex-wrap items-center gap-x-4 font-mono text-xs theme-muted"
              >
                open for
                {[120, 240, 480].map((minutes) => (
                  <button
                    key={minutes}
                    type="button"
                    aria-pressed={duration === minutes}
                    onClick={() => setDuration(minutes)}
                    className={`min-h-11 hover:opacity-70 ${duration === minutes ? "font-bold text-foreground underline decoration-[var(--prose-hashtag)] decoration-2 underline-offset-8" : ""}`}
                  >
                    {minutes / 60} hours
                  </button>
                ))}
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-5">
              <GameButton
                entrance={entrance}
                disabled={loading}
                onControl={(action) => void control(entrance.id, action)}
              />
              {run ? (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void control(entrance.id, "close")}
                  className="min-h-11 font-mono text-xs text-[var(--status-danger)] underline underline-offset-4 disabled:opacity-50"
                >
                  close it
                </button>
              ) : null}
              {operatorLinks[entrance.id] ? (
                <button
                  type="button"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(operatorLinks[entrance.id] ?? "")
                      .then(() => onStatus("Link copied. Send it to whoever is running this"))
                      .catch(() => onError("That didn't copy"))
                  }
                  className="min-h-11 font-mono text-xs underline underline-offset-4"
                >
                  copy a link for whoever runs it
                </button>
              ) : null}
            </div>
            <div className="mt-6">
              <EntranceQr entrance={entrance} />
            </div>
            {run ? (
              <section className="mt-6">
                <h3 className="font-serif text-xl">Rooms</h3>
                {entrance.rooms?.length ? (
                  <ul className="mt-2 divide-y theme-divide font-mono text-xs">
                    {entrance.rooms.map((room) => (
                      <li
                        key={room.roomId}
                        className="flex items-center justify-between gap-3 py-2"
                      >
                        <span className="flex flex-wrap items-center gap-x-2">
                          <span>{room.label}</span>
                          <AdminStatus
                            tone={
                              room.status === "open" || room.status === "started"
                                ? "positive"
                                : adminToneForStatus(room.status)
                            }
                          >
                            {room.status}
                          </AdminStatus>
                        </span>
                        <span className="flex items-center gap-3 theme-muted">
                          {room.playerCount}/{room.capacity}
                          {room.status === "closed" ? null : (
                            <button
                              type="button"
                              disabled={loading}
                              onClick={() => void control(entrance.id, "close-room", room.roomId)}
                              className="min-h-11 underline"
                            >
                              stop filling
                            </button>
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 font-mono text-xs theme-muted">
                    Nobody yet. Rooms fill as people scan.
                  </p>
                )}
              </section>
            ) : null}
            <div className="mt-8 divide-y theme-divide border-y theme-border">
              <Disclosure>
                <DisclosureSummary className={FOLD}>settings</DisclosureSummary>
                <div className="space-y-5 pb-5">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="font-mono text-xs theme-muted">
                      people in a room
                      <input
                        type="number"
                        min={2}
                        max={GAME_POOL_DEFAULTS[entrance.game].capacity}
                        value={draft.targetSize}
                        onChange={(event) =>
                          setDrafts((current) => ({
                            ...current,
                            [entrance.id]: { ...draft, targetSize: Number(event.target.value) },
                          }))
                        }
                        className="mt-1 min-h-11 w-full border-b theme-border bg-transparent text-[var(--foreground)]"
                      />
                    </label>
                    <label className="font-mono text-xs theme-muted">
                      how names show
                      <AppSelect
                        value={draft.nameVisibility}
                        onValueChange={(value) =>
                          setDrafts((current) => ({
                            ...current,
                            [entrance.id]: {
                              ...draft,
                              nameVisibility: value as GamePoolNameVisibility,
                            },
                          }))
                        }
                        options={[
                          { value: "first-names", label: "first names" },
                          { value: "initials", label: "initials" },
                          { value: "counts", label: "just how many" },
                        ]}
                        tone="theme"
                        variant="field"
                        ariaLabel="How names show"
                        className="mt-2"
                      />
                    </label>
                    <div>
                      <label className="flex min-h-11 items-center gap-3 font-mono text-xs theme-muted">
                        <input
                          type="radio"
                          name={`default-pool-${entrance.game}`}
                          checked={draft.isDefault}
                          disabled={loading || Boolean(entrance.retiredAt)}
                          onChange={() => void makeDefault(entrance.id)}
                        />
                        use this one on the website
                      </label>

                      <PoolCheck
                        label="let players choose a room"
                        checked={draft.allowRoomChoice}
                        onChange={(allowRoomChoice) =>
                          setDrafts((current) => ({
                            ...current,
                            [entrance.id]: { ...draft, allowRoomChoice },
                          }))
                        }
                      />
                      <PoolCheck
                        label="let players start another room"
                        checked={draft.allowNewRooms}
                        onChange={(allowNewRooms) =>
                          setDrafts((current) => ({
                            ...current,
                            [entrance.id]: { ...draft, allowNewRooms },
                          }))
                        }
                      />
                    </div>
                  </div>
                  <GameSettingsFields
                    settings={draft.gameSettings.settings}
                    onChange={(settings) =>
                      setDrafts((current) => ({
                        ...current,
                        [entrance.id]: {
                          ...draft,
                          gameSettings: gameSettingsDocument(entrance.game, settings),
                        },
                      }))
                    }
                  />
                  <div className="grid gap-4 sm:grid-cols-2">
                    <PoolScheduleField
                      label="open by itself at"
                      value={draft.scheduledOpenAt}
                      onChange={(scheduledOpenAt) =>
                        setDrafts((current) => ({
                          ...current,
                          [entrance.id]: { ...draft, scheduledOpenAt },
                        }))
                      }
                    />
                    <PoolScheduleField
                      label="close by itself at"
                      value={draft.scheduledCloseAt}
                      onChange={(scheduledCloseAt) =>
                        setDrafts((current) => ({
                          ...current,
                          [entrance.id]: { ...draft, scheduledCloseAt },
                        }))
                      }
                    />
                  </div>
                  <p className="font-mono text-micro theme-muted">
                    Leave the times empty to follow the event. Rooms already playing don&apos;t
                    change.
                  </p>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void save(entrance.id)}
                    className={MAIN}
                  >
                    save
                  </button>
                </div>
              </Disclosure>
              <Disclosure>
                <DisclosureSummary className={FOLD}>copy or move these settings</DisclosureSummary>
                <div className="pb-5">
                  <GamePoolSettingsTransfer
                    entrance={entrance}
                    draft={draft}
                    disabled={loading}
                    onApply={(bundle) => applyBundle(entrance.id, bundle)}
                    onCreate={createFromBundle}
                    onError={onError}
                    onStatus={onStatus}
                  />
                </div>
              </Disclosure>
              {run ? null : (
                <Disclosure>
                  <DisclosureSummary className={FOLD}>
                    new QR, or remove this game
                  </DisclosureSummary>
                  <div className="flex flex-wrap gap-5 pb-3">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={async () => {
                        const confirmed = await confirm({
                          title: "Make a new QR?",
                          description: "The old one stops working, including any you've printed.",
                          confirmLabel: "make a new QR",
                        });
                        if (confirmed) await changeLink(entrance.id, { rotateToken: true });
                      }}
                      className="min-h-11 font-mono text-xs underline"
                    >
                      make a new QR
                    </button>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={async () => {
                        const confirmed = await confirm({
                          title: "Remove this game?",
                          description: "Its QR stops working for good.",
                          confirmLabel: "remove game",
                          intent: "danger",
                        });
                        if (confirmed) await changeLink(entrance.id, { retire: true });
                      }}
                      className="min-h-11 font-mono text-xs text-[var(--status-danger)] underline"
                    >
                      remove game
                    </button>
                  </div>
                </Disclosure>
              )}
            </div>
          </>
        )}
        {dialog}
      </article>
    );
  }

  return (
    <div className="max-w-2xl">
      {loadError ? (
        <AdminLoadError message={loadError} retry={() => void refresh()} retrying={loading} />
      ) : loading && entrances.length === 0 ? (
        <AdminLoading label="Loading games…" />
      ) : current.length === 0 ? (
        <p className="font-serif text-lg">
          No games yet. Add one, and guests scan its QR to join a room.
        </p>
      ) : (
        <ul className="divide-y theme-divide">
          {current.map((entrance) => {
            const status = entranceStatus(entrance);
            return (
              <li key={entrance.id} className="flex min-h-16 items-center gap-4">
                <button
                  type="button"
                  onClick={() => onExpand(entrance.id)}
                  className="min-h-14 min-w-0 flex-1 py-2 text-left hover:opacity-70"
                >
                  <span className="block truncate font-serif text-lg">{entrance.label}</span>
                  <span className="font-mono text-micro">
                    <AdminStatus tone={status.tone}>{status.text}</AdminStatus>
                  </span>
                </button>
                <GameButton
                  entrance={entrance}
                  disabled={loading}
                  onControl={(action) => void control(entrance.id, action)}
                />
                <span aria-hidden="true" className="theme-muted">
                  ›
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {adding ? (
        <div className="mt-6 flex max-w-xl items-end gap-3">
          <div className="min-w-0 flex-1">
            <AppSelect
              value={game}
              onValueChange={(value) => setGame(value as GamePoolGame)}
              options={Object.entries(GAME_POOL_DEFAULTS).map(([value, defaults]) => ({
                value,
                label: defaults.label,
              }))}
              tone="theme"
              variant="field"
              ariaLabel="Game"
            />
          </div>
          <button type="button" disabled={loading} onClick={() => void create()} className={MAIN}>
            add
          </button>
          <button
            type="button"
            onClick={() => setAdding(false)}
            className="min-h-11 font-mono text-xs underline underline-offset-4"
          >
            cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="mt-4 min-h-11 font-mono text-xs underline underline-offset-4 hover:opacity-70"
        >
          + new game
        </button>
      )}
      {removed.length ? (
        <Disclosure className="mt-4">
          <DisclosureSummary className={`${FOLD} theme-muted`}>
            removed games ({removed.length})
          </DisclosureSummary>
          <ul className="pb-3 font-mono text-xs theme-muted">
            {removed.map((entrance) => (
              <li key={entrance.id} className="py-1">
                {entrance.label}
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
      {dialog}
    </div>
  );
}

const MAIN =
  "min-h-11 shrink-0 rounded bg-foreground px-4 font-mono text-xs text-background hover:opacity-80 disabled:opacity-50";
const FOLD = "flex min-h-12 cursor-pointer items-center font-mono text-xs";

function entranceStatus(entrance: GamePoolEntrance): { text: string; tone: AdminStatusTone } {
  if (entrance.retiredAt) return { text: "removed", tone: "neutral" };
  const run = entrance.run;
  if (!run || run.status === "closed") return { text: "closed", tone: "neutral" };
  const players = (entrance.rooms ?? []).reduce((sum, room) => sum + room.playerCount, 0);
  const playing = players ? `, ${players} playing` : "";
  if (run.status === "paused") return { text: `nobody new can join${playing}`, tone: "attention" };
  const until = run.closesAt
    ? ` until ${new Date(run.closesAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: SITE_TIME_ZONE })}`
    : "";
  return { text: `open${until}${playing}`, tone: "positive" };
}

/** The one thing to do next: open it, or stop and restart people joining. */
function GameButton({
  entrance,
  disabled,
  onControl,
}: {
  entrance: GamePoolEntrance;
  disabled: boolean;
  onControl: (action: "open" | "pause" | "resume") => void;
}) {
  const status = entrance.run?.status;
  const [action, label] =
    status === "open"
      ? (["pause", "stop joining"] as const)
      : status === "paused"
        ? (["resume", "let people join"] as const)
        : (["open", "open"] as const);
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={`${label}: ${entrance.label}`}
      onClick={() => onControl(action)}
      className={
        action === "pause"
          ? "min-h-11 shrink-0 rounded border theme-border px-4 font-mono text-xs hover:opacity-70 disabled:opacity-50"
          : MAIN
      }
    >
      {label}
    </button>
  );
}
