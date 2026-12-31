import { SITE_TIME_ZONE } from "@/lib/shared/config";
import { useEffect, useState } from "react";

import { AppImage } from "@/components/AppImage";
import type { EventRecord } from "@/features/events/types";
import { formatLondonDateTime } from "../format";
import {
  scannerPath,
  type ScannerPermissionSet,
  type ScannerLinkRecord,
} from "@/features/tickets/checkpoint-types";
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

const presets = {
  Security: { checkIn: true, requestGuests: false, addGuests: false, approveRequests: false },
  "Trusted helper": {
    checkIn: true,
    requestGuests: true,
    addGuests: false,
    approveRequests: false,
  },
  "Venue manager": {
    checkIn: false,
    requestGuests: false,
    addGuests: false,
    approveRequests: false,
  },
};
type Preset = keyof typeof presets;

function AccessOptions({
  value,
  change,
  disabled,
}: {
  value: ScannerPermissionSet;
  change: (patch: Partial<ScannerPermissionSet>) => void;
  disabled: boolean;
}) {
  return (
    <div className="font-mono text-xs">
      {(
        [
          ["checkIn", "Check people in"],
          ["requestGuests", "Request guest additions"],
          ["approveRequests", "Approve or decline door requests"],
          ["addGuests", "Add guests without approval"],
        ] as const
      ).map(([key, label]) => (
        <label key={key} className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            className="size-4"
            disabled={disabled || (key !== "checkIn" && !value.checkIn)}
            checked={value.checkIn && value[key]}
            onChange={(e) =>
              change(
                key === "checkIn" && !e.target.checked
                  ? presets["Venue manager"]
                  : { [key]: e.target.checked },
              )
            }
          />
          {label}
        </label>
      ))}
      <p className="max-w-sm leading-relaxed theme-muted">
        {!value.checkIn
          ? "View only. Includes pending names. No entry or guest changes."
          : value.addGuests
            ? "Direct additions skip approval and can exceed the ticket limit."
            : value.requestGuests
              ? "Ask for extra guests. They need approval before entry."
              : "Scan tickets or search by name while checking photo ID."}
      </p>
    </div>
  );
}

function localTime(iso: string) {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function Starts({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
}) {
  return (
    <label className="block max-w-xs font-mono text-xs">
      Start on this device’s clock
      <input
        type="datetime-local"
        disabled={disabled}
        className="mt-2 block min-h-11 w-full rounded border theme-border bg-transparent px-2"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {value && Number.isFinite(Date.parse(value)) && (
        <span className="mt-1 block theme-muted">{formatLondonDateTime(value)} London time</span>
      )}
    </label>
  );
}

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
  closesAt,
  refreshPhones,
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
  closesAt?: string;
  refreshPhones: () => Promise<void>;
  onChanged: () => Promise<void>;
}) {
  const [access, setAccess] = useState<ScannerPermissionSet>(presets.Security);
  const [start, setStart] = useState("");
  const [custom, setCustom] = useState(false);
  const scheduled = custom && Number.isFinite(Date.parse(start));
  const invalid = custom && !scheduled;
  const [shownToken, setShownToken] = useState<string>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const teamLabel = `${place.name}${TEAM}`;
  const here = links.filter((link) => live(link) && link.checkpointId === place.id);
  const [pairing, setPairing] = useState<{ code: string; closesAt: string }>();
  const [stale, setStale] = useState(false);
  const paired = here.filter((link) => link.pairedId);
  const polling = place.id === null && (!!closesAt || paired.length > 0);
  useEffect(() => {
    if (!polling) return;
    let pending = false;
    const timer = setInterval(
      async () => {
        if (document.hidden || pending) return;
        pending = true;
        try {
          await refreshPhones();
          setStale(false);
        } catch {
          setStale(true);
        } finally {
          pending = false;
        }
      },
      pairing ? 3000 : 15000,
    );
    return () => clearInterval(timer);
  }, [polling, pairing, refreshPhones]);
  const team = here.find((link) => !link.pairedId && link.label === teamLabel);
  const named = here.filter((link) => !link.pairedId && link !== team);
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
      const result = (await response.json()) as {
        link?: ScannerLinkRecord;
        pairing?: { code: string; closesAt: string };
      };
      await onChanged();
      return result;
    } catch (error) {
      onError(error instanceof Error ? error.message : failure);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const make = async (label: string, namedHelper = false) => {
    const door = place.id === null;
    const chosen = namedHelper ? access : presets.Security;
    if (namedHelper && invalid) return false;
    const made = await send(
      "POST",
      {
        label,
        checkIn: door ? chosen.checkIn : true,
        permissions: door ? chosen : undefined,
        startsAt: namedHelper && scheduled ? new Date(start).toISOString() : undefined,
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
      {place.id === null && !over && (
        <div className="mb-6 max-w-xl border-b theme-border pb-5">
          <h3 className="font-serif text-xl">Security phones</h3>
          {closesAt && closesAt !== pairing?.closesAt && (
            <div className="font-mono text-xs">
              Pairing open until {formatLondonDateTime(closesAt)} London time. A new code replaces
              it.
              <button
                type="button"
                className={QUIET}
                disabled={busy}
                onClick={() =>
                  void send("DELETE", { action: "stop-pairing" }, "Could not stop pairing")
                }
              >
                Stop pairing
              </button>
            </div>
          )}
          {pairing && pairing.closesAt === closesAt ? (
            <PairCode
              pairing={pairing}
              busy={busy}
              close={async (expired) => {
                if (
                  expired ||
                  (await send("DELETE", { action: "stop-pairing" }, "Could not stop pairing"))
                )
                  setPairing(undefined);
              }}
            />
          ) : (
            <>
              <p className="my-3 font-mono text-xs theme-muted">
                One code for five minutes. Each phone gets separate check-in access until the event
                ends.
              </p>
              <button
                type="button"
                className={MAIN}
                disabled={busy}
                onClick={async () => {
                  const result = await send("POST", { action: "pair" }, "Could not open pairing");
                  if (result?.pairing) setPairing(result.pairing);
                }}
              >
                Pair security phones
              </button>
            </>
          )}
          {stale && <p role="status">Phone list may be out of date. Reconnecting…</p>}
          <ul className="mt-3 divide-y theme-divide">
            {paired.map((link) => (
              <PairedPhone
                key={link.token}
                link={link}
                busy={busy}
                turnOff={() => void turnOff(link)}
                rename={async (label) =>
                  Boolean(
                    await send("PATCH", { token: link.token, label }, "Could not rename phone"),
                  )
                }
              />
            ))}
          </ul>
        </div>
      )}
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
          onStart={(startsAt) =>
            void send("PATCH", { token: shown.token, startsAt }, "Could not change start time")
          }
          onPermission={(change) =>
            void send(
              "PATCH",
              { token: shown.token, permissions: change },
              "That could not be saved",
            )
          }
        />
      ) : place.id === null ? null : (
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
              : "Shared scanner, active immediately. Use a named link below for individual control."}
          </p>
        </div>
      )}

      {over ? null : (
        <div className="mt-6">
          <h3 className="font-serif text-xl">New named link</h3>
          {place.id === null && (
            <>
              <div className="my-3 flex flex-wrap gap-2" role="group" aria-label="Access presets">
                {(Object.keys(presets) as Preset[]).map((label) => (
                  <button
                    key={label}
                    type="button"
                    disabled={busy}
                    className="min-h-11 rounded border theme-border px-3 font-mono text-xs aria-pressed:bg-foreground aria-pressed:text-background transition-none"
                    aria-pressed={Object.entries(presets[label]).every(
                      ([k, v]) => access[k as keyof ScannerPermissionSet] === v,
                    )}
                    onClick={() => setAccess(presets[label])}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <AccessOptions
                disabled={busy}
                value={access}
                change={(patch) => setAccess({ ...access, ...patch })}
              />
            </>
          )}
          <label className="flex min-h-11 items-center gap-3 font-mono text-xs">
            <input
              type="checkbox"
              checked={custom}
              disabled={busy}
              onChange={(e) => {
                setCustom(e.target.checked);
                if (!start)
                  setStart(
                    localTime(
                      new Date(
                        Math.max(Date.parse(event.startsAt) - 30 * 60000, Date.now() + 5 * 60000),
                      ).toISOString(),
                    ),
                  );
              }}
            />
            Schedule access
          </label>
          {custom && <Starts value={start} onChange={setStart} disabled={busy} />}
          <p className="my-2 font-mono text-xs theme-muted">
            {custom ? "No guest access before the start." : "Starts immediately."} Ends{" "}
            {formatLondonDateTime(new Date(endsAt).toISOString())} London time.
          </p>
          <AddRow
            label="Name of one helper"
            placeholder="Name or station, e.g. Security 1"
            maxLength={60}
            value={name}
            onChange={setName}
            onAdd={() =>
              void make(name.trim(), true).then((made) => {
                if (made) {
                  setName("");
                  setAccess(presets.Security);
                }
              })
            }
            busy={busy || invalid}
            button="Create link"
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
                {link.startsAt && Date.parse(link.startsAt) > Date.now() && " · scheduled"}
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
  onStart,
  onPermission,
}: {
  link: ScannerLinkRecord;
  isTeam: boolean;
  phones?: { count: number; lastSeen?: string };
  busy: boolean;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  onTurnOff: () => void;
  onStart: (time: string | null) => void;
  onPermission: (change: Partial<ScannerPermissionSet>) => void;
}) {
  const [start, setStart] = useState(link.startsAt ? localTime(link.startsAt) : "");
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
          {link.expiresAt
            ? `Ends ${formatLondonDateTime(link.expiresAt)} London time.`
            : "It works until you turn it off."}
        </p>
        <p className="mt-2 font-mono text-micro">
          <AdminStatus tone={phones?.count ? "positive" : "neutral"}>
            {phonesText(phones)}
          </AdminStatus>
        </p>
        {link.startsAt && Date.parse(link.startsAt) > Date.now() && (
          <div className="my-3">
            <p className="mb-2 font-mono text-xs">
              Scheduled for {formatLondonDateTime(link.startsAt)} London time.
            </p>
            <Starts value={start} onChange={setStart} disabled={busy} />
            <div className="flex gap-4">
              <button
                type="button"
                className={QUIET}
                disabled={busy || !start || start === localTime(link.startsAt)}
                onClick={() => onStart(new Date(start).toISOString())}
              >
                Save start
              </button>
              <button type="button" className={QUIET} disabled={busy} onClick={() => onStart(null)}>
                Start now
              </button>
            </div>
          </div>
        )}
        {link.checkpointId === null && (
          <AccessOptions value={link.permissions} change={onPermission} disabled={busy} />
        )}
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

function PairCode({
  pairing,
  busy,
  close,
}: {
  pairing: { code: string; closesAt: string };
  busy: boolean;
  close: (expired: boolean) => Promise<void>;
}) {
  const [now, setNow] = useState(Date.now);
  const seconds = Math.max(0, Math.ceil((Date.parse(pairing.closesAt) - now) / 1000));
  const { dataUrl, failed } = useQrCode(
    `${window.location.origin}/scan/pair#pair=${pairing.code}`,
    600,
  );
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!seconds) void close(true);
  }, [seconds, close]);
  return (
    <div className="my-4 space-y-3 font-mono text-xs">
      {seconds > 0 && dataUrl && (
        <AppImage
          className="w-full max-w-72 rounded bg-white p-2"
          alt="Pair security phones"
          width={600}
          height={600}
          src={dataUrl}
        />
      )}
      {failed && <p role="alert">Couldn’t draw the code. Stop pairing and try again.</p>}
      <p>Scan with the phone camera, then tap Pair this phone. Keep the code private.</p>
      <p>
        Closes in {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}. Paired phones
        stay active.
      </p>
      <button type="button" disabled={busy} className={MAIN} onClick={() => void close(false)}>
        Stop pairing
      </button>
    </div>
  );
}
function PairedPhone({
  link,
  busy,
  turnOff,
  rename,
}: {
  link: ScannerLinkRecord;
  busy: boolean;
  turnOff: () => void;
  rename: (label: string) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(link.label);
  return (
    <li className="py-2">
      <div className="flex flex-wrap items-center gap-x-4">
        <div className="mr-auto min-w-0 break-words">
          <p className="font-serif text-lg">{link.label}</p>
          <p className="font-mono text-xs theme-muted">
            {link.checkIns ?? 0} checked in ·{" "}
            {link.expiresAt && `ends ${formatLondonDateTime(link.expiresAt)} London time · `}
            {link.lastUsedAt ? `last active ${formatLondonDateTime(link.lastUsedAt)}` : "paired"}
          </p>
        </div>
        <button type="button" className={QUIET} onClick={() => setEditing(!editing)}>
          {editing ? "cancel" : "rename"}
        </button>
        <button type="button" disabled={busy} className={QUIET} onClick={turnOff}>
          turn it off
        </button>
      </div>
      {editing && (
        <AddRow
          label="Phone name"
          maxLength={60}
          value={label}
          onChange={setLabel}
          button="Save name"
          busy={busy}
          onAdd={async () => {
            if (await rename(label.trim())) setEditing(false);
          }}
        />
      )}
    </li>
  );
}
