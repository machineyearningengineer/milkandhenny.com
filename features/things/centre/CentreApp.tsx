import { GameFrame, GameFrameHeader } from "@/features/things/shared/GameFrame";
import { useGameNavigate } from "@/features/things/shared/useGameNavigate";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useGameScreenHistory } from "../shared/useGameScreenHistory";
import { useWebHaptics } from "web-haptics/react";
import { GameLaunch, GameLaunchButton, GameLaunchChoices } from "../shared/GameLaunch";
import { RoomJoinControl } from "../shared/RoomJoinControl";
import { RoomLoadingState } from "../shared/RoomLoadingState";
import { writeExpiringLocalValue } from "../shared/game-storage.client";
import { useGamePreferences } from "../shared/useGamePreferences";
import { GameSettingsTransfer } from "../shared/GameSettingsTransfer";
import { gameSettingsDocument } from "../shared/game-settings";
import { useRememberedPlayerName } from "../shared/useRememberedPlayerName";
import { centreBrowserKeys } from "./centre-keys";
import { recentSoloCentreReplays, type SoloCentreReplay } from "./centre-replays.client";
import { createCentreRoomFn } from "./centre-room.functions";
import { CENTRE_GAME_SETTINGS } from "./settings";
import { primeCentreAudio } from "./centre-sound.client";
import { SoloCentreGame } from "./SoloCentreGame";
import type { CentreDifficulty, CentrePlayerCredentials } from "./types";
import { GamePoolDefaultLaunch } from "../pool/GamePoolDefaultLaunch";
import type { GamePoolDefaultLaunch as GamePoolDefaultLaunchTarget } from "../pool/types";
import { CentreReportButton } from "./CentreReportButton";

const DIFFICULTY_LABELS = ["calm", "easy", "medium", "hard", "brutal"] as const;

function freshSeed() {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

function dailySeed() {
  const day = new Date().toISOString().slice(0, 10);
  let hash = 0x811c9dc5;
  for (const character of `centre:${day}`) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

type SoloChoice = { seed: number; difficulty: CentreDifficulty; ghost?: SoloCentreReplay | null };

export function CentreApp({
  defaultPool,
  initialSolo,
}: {
  defaultPool?: GamePoolDefaultLaunchTarget | null;
  initialSolo?: "new" | "daily" | "ghost";
}) {
  const navigate = useGameNavigate();
  const haptics = useWebHaptics();
  const { preferences, loaded, set, replace } = useGamePreferences("centre", {
    difficulty: CENTRE_GAME_SETTINGS.difficulty,
    delayedRivals: CENTRE_GAME_SETTINGS.delayedRivals,
  });
  const difficulty = preferences.difficulty as CentreDifficulty;
  const [firstSeed] = useState(() => (initialSolo === "daily" ? dailySeed() : freshSeed()));
  const [chosen, setSolo] = useState<SoloChoice | null>(null);
  // The first maze waits for the remembered difficulty; before that there is only the default.
  const solo =
    chosen ??
    (loaded && (initialSolo === "new" || initialSolo === "daily")
      ? { seed: firstSeed, difficulty }
      : null);
  const [recent, setRecent] = useState<SoloCentreReplay[]>([]);
  const { name, setName, remember } = useRememberedPlayerName(32);
  const [joinCode, setJoinCode] = useState("");
  const [panel, setPanel] = useState<"friends" | "join" | "options" | null>(null);
  const [creating, setCreating] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  useGameScreenHistory({
    active: Boolean(solo) && !initialSolo,
    screen: "centre-solo",
    onBack: () => setSolo(null),
  });

  useEffect(() => {
    if (!loaded) return;
    void recentSoloCentreReplays()
      .then((replays) => {
        setRecent(replays);
        if (initialSolo === "ghost")
          setSolo(
            replays[0]
              ? {
                  seed: replays[0].seed,
                  difficulty: replays[0].difficulty,
                  ghost: replays[0],
                }
              : { seed: freshSeed(), difficulty },
          );
      })
      .catch(() => undefined);
  }, [difficulty, initialSolo, loaded]);

  if (initialSolo && !loaded)
    return <RoomLoadingState gamePath="/things/centre" message="Opening the maze…" />;

  if (solo)
    return (
      <SoloCentreGame
        {...solo}
        onExit={() =>
          initialSolo ? void navigate({ to: "/things/centre", replace: true }) : setSolo(null)
        }
        onNewMaze={() => setSolo({ seed: freshSeed(), difficulty })}
      />
    );

  const createRoom = async () => {
    if (!name.trim() || creating) {
      setMessage("Add your name to make a room.");
      return;
    }
    setCreating(true);
    setMessage(null);
    try {
      const room = await createCentreRoomFn({
        data: {
          hostName: name.trim(),
          difficulty,
          delayedRivals: preferences.delayedRivals,
        },
      });
      remember(name);
      sessionStorage.setItem(centreBrowserKeys.invite(room.roomId), room.joinToken);
      const credentials: CentrePlayerCredentials = {
        roomId: room.roomId,
        expiresAt: room.expiresAt,
        playerId: room.playerId,
        playerToken: room.playerToken,
        snapshot: room.snapshot,
      };
      writeExpiringLocalValue(
        centreBrowserKeys.playerSession(room.roomId),
        credentials,
        room.expiresAt,
      );
      void haptics.trigger("success");
      await navigate({ to: "/things/centre/$roomId", params: { roomId: room.roomId } });
    } catch {
      setCreating(false);
      setMessage("Could not make the room. Check your connection and try again.");
    }
  };

  const join = async (code = joinCode) => {
    const roomId = code.trim().toUpperCase();
    if (!/^[A-Z2-9]{7}$/.test(roomId)) {
      setMessage("Enter the 7-character room code.");
      return;
    }
    await navigate({ to: "/things/centre/$roomId", params: { roomId } });
  };

  return (
    <GameFrame tone="theme" className="centre">
      <GameFrameHeader className="centre-header">
        <Link to="/things">← things</Link>
      </GameFrameHeader>
      <main id="main" className="centre-launch">
        <GameLaunch
          tone="theme"
          eyebrow="trace race · 1–8 people"
          title="First to the middle wins."
          description="Find the way to the centre before everyone else. Be fast."
        >
          <div className={`grid gap-3 ${defaultPool ? "sm:grid-cols-2" : ""}`}>
            <GameLaunchButton
              accent="amber"
              onClick={() => {
                primeCentreAudio();
                void navigate({ to: "/things/centre/solo", search: { mode: "new" } });
                void haptics.trigger("selection");
              }}
            >
              new solo maze
            </GameLaunchButton>
            {defaultPool ? (
              <GamePoolDefaultLaunch pool={defaultPool} tone="theme" emphasis="secondary">
                play together
              </GamePoolDefaultLaunch>
            ) : null}
          </div>
          <GameLaunchChoices tone="theme">
            <button
              type="button"
              onClick={() =>
                void navigate({ to: "/things/centre/solo", search: { mode: "daily" } })
              }
              className="min-h-11"
            >
              play today’s maze
            </button>
            {recent[0] ? (
              <button
                type="button"
                onClick={() =>
                  void navigate({ to: "/things/centre/solo", search: { mode: "ghost" } })
                }
                className="min-h-11"
              >
                race my ghost
              </button>
            ) : null}
            {!defaultPool ? (
              <button
                type="button"
                onClick={() => setPanel(panel === "friends" ? null : "friends")}
                aria-pressed={panel === "friends"}
                className="min-h-11"
              >
                play together
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setPanel(panel === "options" ? null : "options")}
              aria-pressed={panel === "options"}
              className="min-h-11"
            >
              change difficulty
            </button>
            {!defaultPool ? (
              <button
                type="button"
                onClick={() => setPanel(panel === "join" ? null : "join")}
                aria-pressed={panel === "join"}
                className="min-h-11"
              >
                enter a room code
              </button>
            ) : null}
          </GameLaunchChoices>
        </GameLaunch>
        {panel === "friends" ? (
          <section className="centre-panel" aria-labelledby="centre-friends-title">
            <h2 id="centre-friends-title">Everyone on their own screen</h2>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void createRoom();
              }}
            >
              <label className="centre-field">
                <span>your name</span>
                <input
                  name="playerName"
                  value={name}
                  maxLength={32}
                  required
                  autoComplete="name"
                  onChange={(event) => {
                    setName(event.target.value);
                    setMessage(null);
                  }}
                />
              </label>
              <label className="centre-check">
                <input
                  type="checkbox"
                  checked={preferences.delayedRivals}
                  onChange={(event) => set("delayedRivals", event.target.checked)}
                />
                <span>show delayed rival dots</span>
              </label>
              <button type="submit" disabled={creating} className="centre-button centre-button--go">
                {creating ? "making room…" : "create room"}
              </button>
            </form>
          </section>
        ) : null}
        {panel === "join" ? (
          <section className="centre-panel" aria-label="Join a room">
            <RoomJoinControl
              value={joinCode}
              gamePath="/things/centre"
              tone="theme"
              message={message}
              onValueChange={(value) => {
                setJoinCode(value);
                setMessage(null);
              }}
              onJoin={join}
            />
          </section>
        ) : null}
        {panel === "options" ? (
          <section className="centre-panel" aria-labelledby="centre-options-title">
            <h2 id="centre-options-title">Options</h2>
            <label className="centre-difficulty">
              <span>difficulty</span>
              <strong>{DIFFICULTY_LABELS[difficulty - 1]}</strong>
              <input
                type="range"
                min={1}
                max={5}
                step={1}
                value={difficulty}
                onChange={(event) => set("difficulty", Number(event.target.value))}
              />
            </label>
            <GameSettingsTransfer
              document={gameSettingsDocument("centre", {
                game: "centre",
                difficulty,
                delayedRivals: preferences.delayedRivals,
              })}
              onApply={replace}
            />
          </section>
        ) : null}
        {message && panel !== "join" ? (
          <p role="status" className="centre-message">
            {message}
          </p>
        ) : null}
        <CentreReportButton phase="launch" />
      </main>
    </GameFrame>
  );
}
