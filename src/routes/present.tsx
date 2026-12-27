import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";

import { getPresentPageFn } from "@/features/event-operations/present.functions";
import {
  type InvitationDesign,
  isInvitationDesign,
  MANAGE_PATH,
} from "@/features/invitation/types";
import { SITE_BRAND } from "@/lib/shared/config";
import { buildSeoHead } from "@/lib/shared/seo";

export const Route = createFileRoute("/present")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { thanks?: boolean; design?: InvitationDesign } => ({
    ...(search.thanks ? { thanks: true } : {}),
    ...(isInvitationDesign(search.design) ? { design: search.design } : {}),
  }),
  loaderDeps: ({ search }) => ({ design: search.design }),
  loader: ({ deps }) => getPresentPageFn({ data: deps }),
  head: () =>
    buildSeoHead({
      title: `Get me a present — ${SITE_BRAND}`,
      description: "It is my birthday.",
      path: "/present",
      robots: "noindex, nofollow",
    }),
  component: PresentPage,
});

const AMOUNT =
  "min-h-14 rounded bg-foreground px-4 font-mono text-lg font-bold text-background hover:opacity-90 disabled:opacity-50";

function PresentPage() {
  const { open, look } = Route.useLoaderData();
  const { thanks, design } = Route.useSearch();
  const [choosing, setChoosing] = useState(false);
  const [amount, setAmount] = useState("10");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const give = async (pounds: number) => {
    if (!(pounds >= 1 && pounds <= 500)) {
      setMessage("Anything from £1 to £500.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/invitation/present", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountMinor: Math.round(pounds * 100), design }),
      });
      const data = (await response.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!response.ok || !data.url) throw new Error(data.error);
      window.location.assign(data.url);
    } catch (error) {
      setMessage(
        (error instanceof Error && error.message) || "That didn't open. Try again in a minute.",
      );
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      {/* Their page and this one share the invitation's colours, so opening it doesn't flash. */}
      {look ? (
        <style>{`:root:root{--background:${look.page};--foreground:${look.text};--stone-400:${look.quiet}}`}</style>
      ) : null}
      <main id="main" className="mx-auto flex w-full max-w-md flex-1 flex-col px-6 py-12">
        {/* Only guests are sent here, from their own page or their email. That page isn't part of the app. */}
        <a
          href={MANAGE_PATH}
          className="inline-flex min-h-11 items-center self-start font-mono text-xs theme-muted transition-colors hover:text-foreground"
        >
          ← my RSVP
        </a>
        <div className="my-auto py-12">
          {thanks ? (
            <>
              <h1 className="font-serif text-5xl leading-none">You're too kind.</h1>
              <p className="mt-6 font-serif text-lg leading-relaxed">
                Now go find something shiny.
              </p>
            </>
          ) : !open ? (
            <>
              <h1 className="font-serif text-5xl leading-none">Just bring yourself.</h1>
              <p className="mt-6 font-serif text-lg leading-relaxed">
                Presents aren't open here yet. Something shiny and some dancing will do.
              </p>
            </>
          ) : (
            <>
              <h1 className="font-serif text-5xl leading-none">It is my birthday.</h1>
              <p className="mt-6 font-serif text-lg leading-relaxed">
                I love a well thought out gift. But genuinely, this is fine too. 👉🏾👈🏾
              </p>
              {choosing ? (
                <form
                  noValidate
                  className="mt-8 grid grid-cols-[1fr_auto] gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void give(Number(amount.replace(/[£,\s]/g, "")));
                  }}
                >
                  <label className="flex min-h-14 items-center gap-1 rounded border-2 border-foreground px-4 font-mono text-lg font-bold">
                    £
                    <input
                      autoFocus
                      inputMode="decimal"
                      autoComplete="off"
                      aria-label="How much, in pounds"
                      aria-describedby="present-message"
                      value={amount}
                      onFocus={(event) => event.target.select()}
                      onChange={(event) => setAmount(event.target.value)}
                      className="min-w-0 flex-1 bg-transparent"
                    />
                  </label>
                  <button type="submit" disabled={busy} className={AMOUNT}>
                    Go
                  </button>
                </form>
              ) : (
                <div className="mt-8 grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    className={AMOUNT}
                    onClick={() => void give(5)}
                  >
                    £5
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className={AMOUNT}
                    onClick={() => void give(10)}
                  >
                    £10
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className={AMOUNT}
                    onClick={() => {
                      setChoosing(true);
                      setMessage("");
                    }}
                  >
                    Other
                  </button>
                </div>
              )}
              <p id="present-message" role="status" className="mt-3 min-h-6 font-mono text-sm">
                {busy ? "Opening the payment page…" : message}
              </p>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
