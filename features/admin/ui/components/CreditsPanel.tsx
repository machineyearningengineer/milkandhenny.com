"use client";

import { useCallback, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { AppSelect } from "@/components/AppSelect";
import { adminCreditGrantsQuery, adminCreditsQuery } from "@/features/credits/credits.queries";
import { slugifyEventTitle } from "@/features/events/types";
import { AdminLoadError, AdminLoading } from "./AdminLoadState";
import { AdminStatus } from "./AdminStatus";

type AuthFetch = (url: string, options?: RequestInit) => Promise<Response>;
function money(minor: number, currency: string) {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(minor / 100);
}

export function CreditsPanel({
  authFetch,
  onError,
  onStatus,
}: {
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const creditsQuery = useQuery(adminCreditsQuery);
  const campaigns = creditsQuery.data?.campaigns ?? [];
  const events = creditsQuery.data?.events ?? [];
  const loading = creditsQuery.isPending;
  const loadError = creditsQuery.error?.message ?? "";
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const grantsQuery = useQuery({
    ...adminCreditGrantsQuery(expanded ?? ""),
    enabled: Boolean(expanded),
  });
  const grants = grantsQuery.data ?? [];
  const [grantDraft, setGrantDraft] = useState({ email: "", displayName: "", units: "1" });
  const [redemptionDraft, setRedemptionDraft] = useState({ eventSlug: "", expiresAt: "" });
  // One for each time the form is opened: trying again is the same credit, a new form never is.
  const [formId, setFormId] = useState("");
  const [draft, setDraft] = useState({
    name: "",
    sourceEventSlug: "",
    ticketTypeId: "",
    amount: "5",
    claimExpiresAt: "",
  });

  const source = events.find((event) => event.slug === draft.sourceEventSlug) ?? events[0];
  const ticketType =
    source?.ticketTypes.find((type) => type.id === draft.ticketTypeId) ?? source?.ticketTypes[0];

  const load = useCallback(async () => {
    const result = await creditsQuery.refetch();
    if (result.error) onError(result.error.message);
  }, [creditsQuery, onError]);

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const response = await authFetch("/api/admin/credits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create-from-tickets",
          ...draft,
          // The same name for another event or ticket is another credit, never a change to the first.
          campaignKey: `${slugifyEventTitle(draft.name) || "credit"}-${formId}`,
          reason: "Made on the credits page",
          sourceEventSlug: source?.slug,
          ticketTypeId: ticketType?.id,
          amountMinor: Math.round(Number(draft.amount) * 100),
          currency: "GBP",
          claimExpiresAt: new Date(draft.claimExpiresAt).toISOString(),
        }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(data.error || "Could not create campaign");
      onStatus("Credit campaign created from the current valid tickets. Nothing was emailed.");
      setOpen(false);
      await queryClient.invalidateQueries({ queryKey: adminCreditsQuery.queryKey });
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not create campaign");
    } finally {
      setBusy(false);
    }
  }

  function toggleCampaign(campaignId: string) {
    if (expanded === campaignId) {
      setExpanded(null);
      return;
    }
    const campaign = campaigns.find((item) => item.id === campaignId);
    setRedemptionDraft({
      eventSlug: campaign?.redemptionEventSlug ?? "",
      expiresAt: campaign?.redeemExpiresAt?.slice(0, 16) ?? "",
    });
    setExpanded(campaignId);
  }

  async function saveRedemptionEvent(campaignId: string) {
    setBusy(true);
    try {
      const response = await authFetch("/api/admin/credits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set-redemption-event",
          campaignId,
          eventSlug: redemptionDraft.eventSlug || null,
          redeemExpiresAt: redemptionDraft.expiresAt
            ? new Date(redemptionDraft.expiresAt).toISOString()
            : null,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(data.error || "Could not update redemption");
      onStatus(
        redemptionDraft.eventSlug
          ? "Credits will apply automatically to that event, one unit per admission ticket."
          : "Automatic redemption is paused until an event is selected.",
      );
      await queryClient.invalidateQueries({ queryKey: adminCreditsQuery.queryKey });
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not update redemption");
    } finally {
      setBusy(false);
    }
  }

  async function updateGrant(action: "grant" | "revoke", campaignId: string, email?: string) {
    setBusy(true);
    try {
      const response = await authFetch("/api/admin/credits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          action === "grant"
            ? { action, campaignId, ...grantDraft, units: Number(grantDraft.units) }
            : { action, campaignId, email },
        ),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(data.error || "Could not update recipient");
      onStatus(action === "grant" ? "Credit recipient saved." : "Credit revoked.");
      setGrantDraft({ email: "", displayName: "", units: "1" });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: adminCreditsQuery.queryKey }),
        queryClient.invalidateQueries({ queryKey: adminCreditGrantsQuery(campaignId).queryKey }),
      ]);
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not update recipient");
    } finally {
      setBusy(false);
    }
  }

  async function copyClaimLink(campaignId: string, email: string) {
    setBusy(true);
    try {
      const response = await authFetch("/api/admin/credits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "claim-link", campaignId, email }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        url?: string;
        error?: string;
      };
      if (!response.ok || !data.url) throw new Error(data.error || "Could not create claim link");
      await navigator.clipboard.writeText(data.url);
      onStatus("A fresh private claim link was copied. Any earlier unused link is now closed.");
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not copy claim link");
    } finally {
      setBusy(false);
    }
  }

  if (loading && campaigns.length === 0) return <AdminLoading label="Loading credit campaigns…" />;
  if (loadError && campaigns.length === 0)
    return <AdminLoadError message={loadError} retry={() => void load()} retrying={loading} />;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="sr-only">Credits</h2>
        </div>
        <button
          type="button"
          onClick={() => {
            setFormId(crypto.randomUUID().slice(0, 8));
            setOpen((value) => !value);
          }}
          className="mh-action mh-action--secondary"
        >
          {open ? "close" : "new campaign"}
        </button>
      </header>

      {open ? (
        <form onSubmit={create} className="grid gap-4 border-b theme-border pb-6 sm:grid-cols-2">
          {(
            [
              ["name", "what it's for", "Food-ticket thank you"],
              ["amount", "credit for each ticket (£)", "5"],
            ] as const
          ).map(([key, label, placeholder]) => (
            <label key={key} className="font-mono text-xs theme-muted">
              {label}
              <input
                required
                value={draft[key]}
                onChange={(event) => setDraft((value) => ({ ...value, [key]: event.target.value }))}
                placeholder={placeholder}
                className="mt-2 min-h-11 w-full rounded-md border theme-border bg-transparent px-3 text-foreground"
              />
            </label>
          ))}
          <div className="font-mono text-xs theme-muted">
            for people who had a ticket to
            <AppSelect
              value={source?.slug ?? ""}
              onValueChange={(sourceEventSlug) =>
                setDraft((value) => ({ ...value, sourceEventSlug, ticketTypeId: "" }))
              }
              options={events.map((event) => ({ value: event.slug, label: event.title }))}
              variant="field"
              ariaLabel="Event they had a ticket to"
              className="mt-2"
            />
          </div>
          <div className="font-mono text-xs theme-muted">
            which ticket
            <AppSelect
              value={ticketType?.id ?? ""}
              onValueChange={(ticketTypeId) => setDraft((value) => ({ ...value, ticketTypeId }))}
              options={(source?.ticketTypes ?? []).map((type) => ({
                value: type.id,
                label: type.name,
              }))}
              variant="field"
              ariaLabel="Which ticket"
              className="mt-2"
            />
          </div>
          <label className="font-mono text-xs theme-muted">
            claim by
            <input
              required
              type="datetime-local"
              value={draft.claimExpiresAt}
              onChange={(event) =>
                setDraft((value) => ({ ...value, claimExpiresAt: event.target.value }))
              }
              className="mt-2 min-h-11 w-full rounded-md border theme-border bg-transparent px-3 text-foreground"
            />
          </label>
          <button
            disabled={busy || !ticketType}
            className="mh-action mh-action--primary sm:col-span-2 sm:w-fit"
          >
            {busy ? "creating…" : "create without sending"}
          </button>
        </form>
      ) : null}

      <div>
        {campaigns.length === 0 ? (
          <p className="font-mono text-xs theme-muted">No credit campaigns yet.</p>
        ) : (
          campaigns.map((campaign) => (
            <article key={campaign.id} className="border-b theme-border py-5">
              <button
                type="button"
                onClick={() => toggleCampaign(campaign.id)}
                aria-expanded={expanded === campaign.id}
                className="grid min-h-11 w-full gap-4 text-left sm:grid-cols-[1fr_auto]"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-3">
                    <h3 className="font-serif text-2xl">{campaign.name}</h3>
                    <AdminStatus tone={campaign.status === "active" ? "positive" : "neutral"}>
                      {campaign.status}
                    </AdminStatus>
                  </div>
                  <p className="mt-2 font-mono text-xs theme-muted">
                    {money(campaign.amountMinor, campaign.currency)} per ticket, {campaign.units}{" "}
                    units across {campaign.recipients} people
                  </p>
                  <p className="mt-1 font-mono text-xs theme-muted">
                    {campaign.claimedRecipients} claimed, {campaign.claimedUnits} units saved,{" "}
                    {campaign.redeemedUnits} redeemed, {campaign.revokedRecipients} revoked
                  </p>
                </div>
                <div className="text-left font-mono text-xs sm:text-right">
                  <p className="theme-faint">maximum promise</p>
                  <p className="mt-1 text-lg">
                    {money(campaign.amountMinor * campaign.units, campaign.currency)}
                  </p>
                  <p className="mt-1 theme-muted">
                    claim by {new Date(campaign.claimExpiresAt).toLocaleDateString("en-GB")}
                  </p>
                  <p className="mt-2 underline underline-offset-4">
                    {expanded === campaign.id ? "close recipients" : "manage recipients"}
                  </p>
                </div>
              </button>
              {expanded === campaign.id ? (
                <div className="mt-5 border-t theme-border pt-5">
                  <section aria-labelledby={`redemption-${campaign.id}`}>
                    <h4 id={`redemption-${campaign.id}`} className="font-serif text-xl">
                      Where these credits work
                    </h4>
                    <p className="mt-2 max-w-2xl font-mono text-xs leading-relaxed theme-muted">
                      One comes off each ticket. No event, nothing comes off.
                    </p>
                    <div className="admin-form-row mt-4 grid gap-3 sm:grid-cols-[1fr_15rem_auto] sm:items-end">
                      <label className="font-mono text-xs theme-muted">
                        eligible event
                        <AppSelect
                          value={redemptionDraft.eventSlug}
                          onValueChange={(eventSlug) =>
                            setRedemptionDraft((value) => ({ ...value, eventSlug }))
                          }
                          options={[
                            { value: "", label: "not selected — redemption paused" },
                            ...events.map((event) => ({ value: event.slug, label: event.title })),
                          ]}
                          ariaLabel="eligible redemption event"
                          variant="field"
                          className="mt-2"
                        />
                      </label>
                      <label className="font-mono text-xs theme-muted">
                        use by (optional)
                        <input
                          type="datetime-local"
                          value={redemptionDraft.expiresAt}
                          onChange={(event) =>
                            setRedemptionDraft((value) => ({
                              ...value,
                              expiresAt: event.target.value,
                            }))
                          }
                          className="mt-2 min-h-11 w-full rounded-md border theme-border bg-transparent px-3 text-foreground"
                        />
                      </label>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void saveRedemptionEvent(campaign.id)}
                        className="mh-action mh-action--primary"
                      >
                        save redemption
                      </button>
                    </div>
                  </section>
                  <div className="my-6 border-t theme-border" />
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void updateGrant("grant", campaign.id);
                    }}
                    className="grid gap-3 sm:grid-cols-[1fr_1fr_7rem_auto] sm:items-end"
                  >
                    <label className="font-mono text-xs theme-muted">
                      email
                      <input
                        type="email"
                        required
                        value={grantDraft.email}
                        onChange={(event) =>
                          setGrantDraft((value) => ({ ...value, email: event.target.value }))
                        }
                        className="mt-2 min-h-11 w-full rounded-md border theme-border bg-transparent px-3 text-foreground"
                      />
                    </label>
                    <label className="font-mono text-xs theme-muted">
                      name (optional)
                      <input
                        value={grantDraft.displayName}
                        onChange={(event) =>
                          setGrantDraft((value) => ({ ...value, displayName: event.target.value }))
                        }
                        className="mt-2 min-h-11 w-full rounded-md border theme-border bg-transparent px-3 text-foreground"
                      />
                    </label>
                    <label className="font-mono text-xs theme-muted">
                      units
                      <input
                        type="number"
                        min="1"
                        max="100"
                        required
                        value={grantDraft.units}
                        onChange={(event) =>
                          setGrantDraft((value) => ({ ...value, units: event.target.value }))
                        }
                        className="mt-2 min-h-11 w-full rounded-md border theme-border bg-transparent px-3 text-foreground"
                      />
                    </label>
                    <button disabled={busy} className="mh-action mh-action--secondary">
                      add / update
                    </button>
                  </form>
                  <div className="mt-4 divide-y theme-border-faint border-y theme-border">
                    {grantsQuery.isPending ? <AdminLoading label="Loading recipients…" /> : null}
                    {grantsQuery.error ? (
                      <AdminLoadError
                        message={grantsQuery.error.message}
                        retry={() => void grantsQuery.refetch()}
                      />
                    ) : null}
                    {grants.map((grant) => (
                      <div
                        key={grant.id}
                        className="flex flex-wrap items-center justify-between gap-3 py-3 font-mono text-xs"
                      >
                        <div>
                          <p>{grant.displayName || grant.email}</p>
                          <p className="mt-1 theme-muted">
                            {grant.displayName ? `${grant.email}, ` : ""}
                            {grant.remainingUnits} remaining of {grant.units},{" "}
                            {grant.reservedUnits ? `${grant.reservedUnits} in checkout, ` : ""}
                            {grant.redeemedUnits ? `${grant.redeemedUnits} used, ` : ""}
                            {grant.revokedAt
                              ? "revoked"
                              : grant.claimedAt
                                ? "claimed"
                                : "not claimed"}
                          </p>
                        </div>
                        {!grant.revokedAt ? (
                          <div className="flex items-center gap-4">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void copyClaimLink(campaign.id, grant.email)}
                              className="min-h-11 underline underline-offset-4"
                            >
                              copy claim link
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void updateGrant("revoke", campaign.id, grant.email)}
                              className="min-h-11 underline underline-offset-4 theme-muted"
                            >
                              revoke
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </article>
          ))
        )}
      </div>
    </div>
  );
}
