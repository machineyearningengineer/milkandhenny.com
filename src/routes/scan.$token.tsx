import { useEffect, useState } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";

import { SITE_NAME } from "@/lib/shared/config";
import { buildSeoHead } from "@/lib/shared/seo";
import { pairSecurityFn, getScannerPageFn } from "@/features/tickets/scanner.functions";
import { forgetScanner, rememberScanner } from "@/features/tickets/scanner-memory";
import { DoorGuestList, DoorScanner } from "@/features/tickets/ui/DoorScanner";
import { CheckpointScanner } from "@/features/tickets/ui/CheckpointScanner";

/**
 * Shared-link scanner.
 *
 * The token in the URL is the credential: the admin makes a link per person
 * per station and sends it over chat. No PIN, no sign-in — open it and
 * scan. Revoking the link in admin kills it on the next scan.
 */
export const Route = createFileRoute("/scan/$token")({
  loader: {
    handler: ({ params }) => getScannerPageFn({ data: { token: params.token } }),
    staleReloadMode: "blocking",
  },
  staleTime: 0,
  gcTime: 0,
  preload: false,
  component: ScanRoute,
  head: ({ params }) =>
    buildSeoHead({
      title: `Scanner — ${SITE_NAME}`,
      description: "A private Milk & Henny event scanner.",
      path: `/scan/${params.token}`,
      robots: "noindex, nofollow",
      referrer: "no-referrer",
    }),
});

function Upcoming({ startsAt }: { startsAt: string }) {
  useEffect(() => {
    const timer = window.setTimeout(
      () => window.location.reload(),
      Math.min(2147483647, Math.max(5000, Date.parse(startsAt) - Date.now() + 500)),
    );
    return () => window.clearTimeout(timer);
  }, [startsAt]);
  return (
    <main id="main" className="mx-auto max-w-md px-6 py-16">
      <h1 className="font-serif text-3xl">Your shift hasn’t started yet</h1>
      <p className="mt-4 font-mono text-sm">
        Access opens{" "}
        {new Date(startsAt).toLocaleString("en-GB", {
          timeZone: "Europe/London",
          dateStyle: "medium",
          timeStyle: "short",
        })}{" "}
        London time. This page will refresh automatically.
      </p>
      <button className="mt-4 min-h-11 underline" onClick={() => window.location.reload()}>
        Check again
      </button>
    </main>
  );
}

function DeadLink({ token }: { token: string }) {
  // A dead link must not keep resurfacing in the resume prompt.
  useEffect(() => {
    forgetScanner(token);
  }, [token]);

  return (
    <div className="min-h-dvh bg-background flex items-center justify-center p-6">
      <main id="main" className="w-full max-w-xs text-center">
        <p className="font-mono text-micro theme-muted tracking-widest uppercase">scanner</p>
        <h1 className="mt-2 font-serif text-2xl text-foreground">This link isn't active</h1>
        <p className="mt-4 font-mono text-xs theme-muted leading-relaxed">
          It may have been turned off or expired. Ask the organiser to send you a fresh scanner
          link.
        </p>
        <p className="mt-6">
          <Link to="/scan" className="font-mono text-micro theme-muted underline">
            other scanners on this phone
          </Link>
        </p>
      </main>
    </div>
  );
}

function PairPhone() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function pair() {
    setBusy(true);
    try {
      const code = new URLSearchParams(window.location.hash.slice(1)).get("pair") ?? "";
      const result = await pairSecurityFn({ data: { code } });
      if (result.token) {
        window.location.replace("/scan/" + result.token);
        return;
      }
      setError("Pairing is closed or this phone was turned off. Ask the organiser.");
    } catch {
      setError("Check your connection and try again.");
    }
    setBusy(false);
  }
  return (
    <main id="main" className="mx-auto max-w-md space-y-5 px-6 py-16">
      <p className="font-mono text-xs">milk &amp; henny · door</p>
      <h1 className="font-serif text-3xl">Pair this phone</h1>
      <p>
        Open in Safari or Chrome. Use this same browser for your shift. You can check tickets and
        undo your own recent scans.
      </p>
      <button
        type="button"
        className="min-h-12 w-full rounded bg-foreground font-mono text-background"
        disabled={busy}
        onClick={() => void pair()}
      >
        {busy ? "Pairing…" : "Pair this phone"}
      </button>
      {error && <p role="alert">{error}</p>}
    </main>
  );
}

function ScanRoute() {
  const data = Route.useLoaderData();
  const { token } = Route.useParams();

  // Opening a live link earns a spot in this device's memory, so losing the
  // tab never means losing access.
  useEffect(() => {
    if (!data.found) return;
    rememberScanner({
      token: data.token,
      label: data.label,
      station: data.mode === "door" ? "door" : data.checkpoint.name,
      eventTitle: data.eventTitle,
    });
  }, [data]);

  if (token === "pair") return <PairPhone />;
  if (!data.found && data.startsAt) return <Upcoming startsAt={data.startsAt} />;
  if (!data.found) return <DeadLink token={token} />;

  if (data.mode === "door") {
    if (!data.door.checkIn) return <DoorGuestList key={token} initial={data.door} token={token} />;
    return (
      <DoorScanner
        key={JSON.stringify([token, data.permissions])}
        eventSlug={data.eventSlug}
        eventTitle={data.eventTitle}
        initialManifest={data.door.manifestHashes}
        initialTickets={data.door.tickets}
        initialSummary={data.door.summary}
        scannerToken={data.token}
        scannerLabel={data.label}
        scannerRole={data.role}
        scannerPermissions={data.permissions}
        initialRequests={data.requests}
      />
    );
  }

  return (
    <CheckpointScanner
      token={data.token}
      eventSlug={data.eventSlug}
      eventTitle={data.eventTitle}
      checkpoint={data.checkpoint}
      initialSummary={data.summary}
      initialTickets={data.tickets}
    />
  );
}
