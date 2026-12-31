import { SITE_TIME_ZONE } from "@/lib/shared/config";
import { useEffect, useState } from "react";

import { AppImage } from "@/components/AppImage";
import type { EventRecord } from "@/features/events/types";
import { scannerPath, type ScannerLinkRecord } from "@/features/tickets/checkpoint-types";
import { useQrCode } from "@/hooks/useQrCode";
import { AddRow } from "./AddRow";
import { AdminStatus } from "./AdminStatus";
import {
  readErrorMessage,
  type AuthFetch,
  type ConfirmAction,
  type StepUpHelpers,
} from "./event-tools";

const MAIN =
  "min-h-11 rounded bg-foreground px-4 font-mono text-xs text-background hover:opacity-80 disabled:opacity-50";
const QUIET =
  "min-h-11 font-mono text-xs underline underline-offset-4 hover:opacity-70 disabled:opacity-50";
/** Set by us, so a shared link is still known after its place is renamed. */
const TEAM = " team";

export type ScanPlace = { id: string | null; name: string };
/** The one place every event has. A scan here lets somebody in. */
export const DOOR: ScanPlace = { id: null, name: "Door" };

const HOURS_12 = 12 * 60 * 60_000;

const live = (link: ScannerLinkRecord) =>
  !link.revokedAt && (!link.expiresAt || Date.parse(link.expiresAt) > Date.now());

/**
 * The quickest way to put someone on the door: they point their phone at a QR and scan tickets.
 * There is one for the whole team, and one each for anybody who should be stopped on their own.
 */
export function ScannerLinks({
  event,
  place,
  links,
  devices,
  authFetch,
  onError,
  onStatus,
  confirmAction,
  stepUp,
  onChanged,
}: {
  event: EventRecord;
  place: ScanPlace;
  links: readonly ScannerLinkRecord[];
  devices: Record<string, { count: number; lastSeen?: string }>;
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  confirmAction: ConfirmAction;
  stepUp: StepUpHelpers;
  onChanged: () => Promise<void>;
}) {
  const [checkIn, setCheckIn] = useState(true);
  const [shownToken, setShownToken] = useState<string>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const teamLabel = `${place.name}${TEAM}`;
  const here = links.filter((link) => live(link) && link.checkpointId === place.id);
  const team = here.find((link) => link.label.endsWith(TEAM));
  const named = here.filter((link) => link !== team);
  const shown = here.find((link) => link.token === shownToken) ?? team;
  const endsAt = event.endsAt ? Date.parse(event.endsAt) : Date.parse(event.startsAt) + HOURS_12;
  const over = endsAt <= Date.now();

  const send = async (method: "POST" | "PATCH" | "DELETE", body: object, failure: string) => {
    let headers: Record<string, string> = { "Content-Type": "application/json" };
    // Turning a link off never waits for a password.
    if (method !== "DELETE") {
      const token = await stepUp.ensureStepUpToken();
      if (!token.ok) {
        if (!token.cancelled) onError(token.error ?? "Step-up failed");
        return null;
      }
      headers = stepUp.withStepUpHeaders(token.token, headers);
    }
    setBusy(true);
    onError("");
    try {
      const response = await authFetch(`/api/admin/events/${event.slug}/scanner-links`, {
        method,
        headers,
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(await readErrorMessage(response, failure));
      const result = (await response.json()) as { link?: ScannerLinkRecord };
      await onChanged();
      return result;
    } catch (error) {
      onError(error instanceof Error ? error.message : failure);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const make = async (label: string, allowCheckIn = true) => {
    const made = await send(
      "POST",
      {
        label,
        checkIn: allowCheckIn,
        checkpointId: place.id,
        expiresAt: new Date(endsAt).toISOString(),
      },
      "The scanner link could not be made",
    );
    if (made?.link) setShownToken(made.link.token);
    return Boolean(made?.link);
  };

  const turnOff = async (link: ScannerLinkRecord) => {
    const phones = devices[link.token]?.count ?? 0;
    const confirmed =
      phones === 0 ||
      (await confirmAction({
        title: `Turn off ${link.label}?`,
        description: `${phones === 1 ? "The phone" : `All ${phones} phones`} using it can't scan any more. You can make a new one straight away.`,
        confirmLabel: "turn it off",
        intent: "danger",
      }));
    if (!confirmed) return;
    if (await send("DELETE", { token: link.token }, "The link could not be turned off"))
      onStatus(`${link.label} is turned off`);
  };

  return (
    <div>
      {shown ? (
        <ShownLink
          key={shown.token}
          link={shown}
          isTeam={shown === team}
          phones={devices[shown.token]}
          busy={busy}
          onError={onError}
          onStatus={onStatus}
          onTurnOff={() => void turnOff(shown)}
          onPermission={(change) =>
            void send(
              "PATCH",
              { token: shown.token, permissions: change },
              "That could not be saved",
            )
          }
        />
      ) : (
        <div>
          <button
            type="button"
            disabled={busy || over}
            onClick={() => void make(teamLabel)}
            className={MAIN}
          >
            {busy ? "making it…" : "show a QR to scan"}
          </button>
          <p className="mt-2 font-mono text-micro theme-muted">
            {over
              ? "This event is over."
              : "They point their phone at it and start. No app, no account."}
          </p>
        </div>
      )}

      {over ? null : (
        <div className="mt-6">
          {place.id === null && (
            <label className="flex min-h-11 items-center gap-3 font-mono text-xs">
              <input
                type="checkbox"
                checked={checkIn}
                disabled={busy}
                onChange={(e) => setCheckIn(e.target.checked)}
              />
              New helper can check people in
            </label>
          )}
          {place.id === null && !checkIn && (
            <p className="font-mono text-xs theme-muted">
              View only. They can search the guest list but can’t check in or add anyone.
            </p>
          )}
          <AddRow
            label="Name of one helper"
            placeholder="or one just for… their name"
            maxLength={60}
            value={name}
            onChange={setName}
            onAdd={() =>
              void make(name.trim(), checkIn).then((made) => {
                if (made) setName("");
              })
            }
            busy={busy}
            button="+ add"
            className="mt-1"
          />
        </div>
      )}
      {named.length ? (
        <ul className="mt-3 max-w-xl divide-y theme-divide border-y theme-border">
          {(team && shown !== team ? [team, ...named] : named).map((link) => (
            <li key={link.token} className="flex min-h-12 items-center justify-between gap-4">
              <span className="min-w-0 truncate font-serif text-base">
                {link.label}
                {!link.permissions.checkIn && " · view only"}
                <span className="ml-3 font-mono text-micro theme-muted">
                  {phonesText(devices[link.token])}
                </span>
              </span>
              {link === shown ? (
                <span className="font-mono text-xs theme-muted">showing</span>
              ) : (
                <button
                  type="button"
                  onClick={() => setShownToken(link.token)}
                  className={`shrink-0 ${QUIET}`}
                >
                  show QR
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function phonesText(info?: { count: number; lastSeen?: string }) {
  if (!info?.count) return "not opened yet";
  const seen = info.lastSeen
    ? `, last used ${new Date(info.lastSeen).toLocaleString("en-GB", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: SITE_TIME_ZONE,
      })}`
    : "";
  return `${info.count} ${info.count === 1 ? "phone" : "phones"}${seen}`;
}

function ShownLink({
  link,
  isTeam,
  phones,
  busy,
  onError,
  onStatus,
  onTurnOff,
  onPermission,
}: {
  link: ScannerLinkRecord;
  isTeam: boolean;
  phones?: { count: number; lastSeen?: string };
  busy: boolean;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  onTurnOff: () => void;
  onPermission: (change: { checkIn: boolean } | { addGuests: boolean }) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => setUrl(`${window.location.origin}${scannerPath(link.token)}`), [link.token]);
  const { dataUrl, failed } = useQrCode(url, 480);

  const share = async () => {
    if (!url) return;
    if (navigator.share) {
      try {
        await navigator.share({ title: "Ticket scanner", url });
      } catch {
        // They closed the share sheet.
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      onStatus("Link copied. Send it to them");
    } catch {
      onError("The link couldn't be copied. Show them the QR instead");
    }
  };

  return (
    <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
      <div className="grid size-60 shrink-0 place-items-center self-center rounded bg-white p-2 sm:self-auto">
        {dataUrl ? (
          <AppImage
            src={dataUrl}
            alt={`QR that opens the scanner for ${link.label}`}
            width={480}
            height={480}
            className="size-full"
          />
        ) : failed ? (
          <span className="font-mono text-micro text-black">Send the link instead</span>
        ) : null}
      </div>
      <div className="min-w-0">
        <p className="font-serif text-xl">
          {isTeam ? "Point a phone at this to start" : `Just for ${link.label}`}
        </p>
        <p className="mt-1 max-w-sm font-mono text-micro leading-relaxed theme-muted">
          {isTeam
            ? "Any phone, as many people as you like. No app, no account."
            : "Turn it off without stopping anyone else."}{" "}
          {link.expiresAt ? "It stops when the event ends." : "It works until you turn it off."}
        </p>
        <p className="mt-2 font-mono text-micro">
          <AdminStatus tone={phones?.count ? "positive" : "neutral"}>
            {phonesText(phones)}
          </AdminStatus>
        </p>
        {link.checkpointId === null ? (
          <>
            <label className="mt-1 flex min-h-11 cursor-pointer items-center gap-3 font-mono text-xs">
              <input
                type="checkbox"
                disabled={busy}
                checked={link.permissions.checkIn}
                onChange={(e) => onPermission({ checkIn: e.target.checked })}
              />
              can check people in
            </label>
            {!link.permissions.checkIn && (
              <p className="font-mono text-xs theme-muted">
                View only. Guest requests and additions are off.
              </p>
            )}
            <label className="mt-1 flex min-h-11 cursor-pointer items-center gap-3 font-mono text-xs">
              <input
                type="checkbox"
                checked={link.permissions.checkIn && link.permissions.addGuests}
                disabled={busy || !link.permissions.checkIn}
                onChange={(change) => onPermission({ addGuests: change.target.checked })}
              />
              can add people who aren&apos;t on the list
            </label>
          </>
        ) : null}
        <div className="mt-1 flex flex-wrap items-center gap-5">
          <button type="button" onClick={() => void share()} className={MAIN}>
            send the link
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onTurnOff}
            className={`${QUIET} text-[var(--status-danger)]`}
          >
            turn it off
          </button>
        </div>
      </div>
    </div>
  );
}
