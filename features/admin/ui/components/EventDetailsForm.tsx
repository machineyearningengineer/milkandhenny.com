import { useEffect, useId, useRef } from "react";
import { AppImage } from "@/components/AppImage";
import { AppSelect } from "@/components/AppSelect";
import { Disclosure, DisclosureSummary } from "@/components/Disclosure";
import {
  EVENT_HERO_HEIGHTS,
  EVENT_STATUSES,
  heroImageHeightClass,
  isEventHeroHeight,
  isEventStatus,
  type EventHeroHeight,
} from "@/features/events/types";
import { AdminFormAction } from "./AdminFormAction";
import { AdminTextField as Field } from "./AdminTextField";
import type { Draft } from "./event-editor-state";

const HERO_HEIGHT_LABELS: Record<EventHeroHeight, string> = {
  natural: "natural — the image's own height",
  tall: "tall — 70% of the screen",
  medium: "medium — 45% of the screen",
  short: "short — 28% of the screen",
};

export function EventDetailsForm({
  draft,
  setDraft,
  isNew,
  saving,
  error: editorError,
  onSave,
  onCancel,
}: {
  draft: Draft;
  setDraft: (draft: Draft | ((current: Draft) => Draft)) => void;
  isNew: boolean;
  saving: boolean;
  error: string | null;
  onSave: () => void;
  /** Left out while there is nothing to undo. */
  onCancel?: () => void;
}) {
  const statusId = useId();
  const heroHeightId = useId();
  const editorErrorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (editorError) editorErrorRef.current?.focus();
  }, [editorError]);
  return (
    <form
      onSubmit={(formEvent) => {
        formEvent.preventDefault();
        onSave();
      }}
      className="space-y-4"
    >
      {editorError ? (
        <p
          ref={editorErrorRef}
          tabIndex={-1}
          role="alert"
          className="font-mono text-sm text-[var(--status-danger)]"
        >
          {editorError} Nothing you typed is lost.
        </p>
      ) : null}
      <h4 className="font-mono text-xs font-bold">event essentials</h4>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          required
          label="title"
          value={draft.title}
          onChange={(value) => setDraft({ ...draft, title: value })}
        />
        <Field
          label="slug"
          value={draft.slug}
          onChange={(value) => setDraft({ ...draft, slug: value })}
          hint="blank = from title"
        />
        <Field
          label="tagline"
          value={draft.tagline}
          onChange={(value) => setDraft({ ...draft, tagline: value })}
        />
        <div>
          <label htmlFor={statusId} className="font-mono text-micro theme-muted tracking-wide">
            status
          </label>
          <AppSelect
            id={statusId}
            value={draft.status}
            onValueChange={(value) => isEventStatus(value) && setDraft({ ...draft, status: value })}
            options={EVENT_STATUSES.map((status) => ({ value: status, label: status }))}
            variant="field"
            className="mt-1 rounded text-sm"
          />
        </div>
        <Field
          required
          label={`starts (${draft.timezone})`}
          type="datetime-local"
          value={draft.startsAt}
          onChange={(value) => setDraft({ ...draft, startsAt: value })}
        />
        <Field
          label={`doors (${draft.timezone})`}
          type="datetime-local"
          value={draft.doorsAt}
          onChange={(value) => setDraft({ ...draft, doorsAt: value })}
        />
        <Field
          label={`ends (${draft.timezone})`}
          type="datetime-local"
          value={draft.endsAt}
          onChange={(value) => setDraft({ ...draft, endsAt: value })}
        />
        <Field
          label="overall capacity"
          type="number"
          value={draft.capacity}
          onChange={(value) => setDraft({ ...draft, capacity: value })}
        />
        <Field
          label="area (public)"
          value={draft.area}
          onChange={(value) => setDraft({ ...draft, area: value })}
          hint="required to publish"
        />
        <Field
          label="timezone"
          value={draft.timezone}
          onChange={(value) => setDraft({ ...draft, timezone: value })}
        />
      </div>
      <h4 className="font-mono text-xs font-bold">venue and access</h4>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label="venue (ticket holders)"
          value={draft.venueName}
          onChange={(value) => setDraft({ ...draft, venueName: value })}
        />
        <Field
          label="address (ticket holders)"
          value={draft.address}
          onChange={(value) => setDraft({ ...draft, address: value })}
        />
        <Field
          label="door code"
          value={draft.doorCode}
          onChange={(value) => setDraft({ ...draft, doorCode: value })}
        />
        <Field
          label="three-word hint"
          value={draft.threeWordHint}
          onChange={(value) => setDraft({ ...draft, threeWordHint: value })}
        />
        <Field
          label="map URL"
          value={draft.mapUrl}
          onChange={(value) => setDraft({ ...draft, mapUrl: value })}
        />
        <Field
          label="transport note"
          value={draft.transportNote}
          onChange={(value) => setDraft({ ...draft, transportNote: value })}
        />
        <Field
          label="lineup"
          value={draft.lineup}
          onChange={(value) => setDraft({ ...draft, lineup: value })}
          hint="comma separated"
        />
        <Field
          label="age limit"
          value={draft.ageLimit}
          onChange={(value) => setDraft({ ...draft, ageLimit: value })}
        />
        <Field
          label="dress code"
          value={draft.dressCode}
          onChange={(value) => setDraft({ ...draft, dressCode: value })}
        />
      </div>
      <Disclosure className="border-t theme-border pt-2">
        <DisclosureSummary className="min-h-11 cursor-pointer py-3 font-mono text-xs font-bold">
          publishing and images
        </DisclosureSummary>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="hero image URL"
            value={draft.heroImage}
            onChange={(value) =>
              setDraft({
                ...draft,
                heroImage: value,
                heroImageWidth: undefined,
                heroImageHeight: undefined,
              })
            }
          />
          <div>
            <label
              htmlFor={heroHeightId}
              className="font-mono text-micro theme-muted tracking-wide"
            >
              hero height
            </label>
            <AppSelect
              id={heroHeightId}
              value={draft.heroHeight}
              onValueChange={(value) =>
                isEventHeroHeight(value) && setDraft({ ...draft, heroHeight: value })
              }
              options={EVENT_HERO_HEIGHTS.map((height) => ({
                value: height,
                label: HERO_HEIGHT_LABELS[height],
              }))}
              variant="field"
              className="mt-1 rounded text-sm"
            />
            <p className="mt-1 font-mono text-micro theme-faint">natural shows the whole picture</p>
          </div>
          <Field
            label="social image URL"
            value={draft.ogImage}
            onChange={(value) => setDraft({ ...draft, ogImage: value })}
            hint="empty uses the main picture"
          />
          <Field
            label="marketing story path"
            value={draft.marketingPath}
            onChange={(value) => setDraft({ ...draft, marketingPath: value })}
            hint="like /pitch-night"
          />
        </div>

        {draft.heroImage && (
          <div className="media-image-placeholder overflow-hidden rounded-lg">
            <AppImage
              src={draft.heroImage}
              alt="Event hero preview"
              width={draft.heroImageWidth}
              height={draft.heroImageHeight}
              reveal
              onLoad={(event) => {
                const { naturalWidth, naturalHeight } = event.currentTarget;
                if (naturalWidth <= 0 || naturalHeight <= 0) return;
                setDraft((current) =>
                  current.heroImage === draft.heroImage &&
                  (current.heroImageWidth !== naturalWidth ||
                    current.heroImageHeight !== naturalHeight)
                    ? {
                        ...current,
                        heroImageWidth: naturalWidth,
                        heroImageHeight: naturalHeight,
                      }
                    : current,
                );
              }}
              className={`w-full h-auto rounded-lg ${
                draft.heroHeight === "natural"
                  ? "max-h-64 object-cover"
                  : heroImageHeightClass(draft.heroHeight)
              }`}
            />
          </div>
        )}

        <Field
          label="description (markdown)"
          value={draft.description}
          onChange={(value) => setDraft({ ...draft, description: value })}
          rows={5}
        />
      </Disclosure>
      <Disclosure className="border-t theme-border pt-2">
        <DisclosureSummary className="min-h-11 cursor-pointer py-3 font-mono text-xs font-bold">
          policies and terms
        </DisclosureSummary>
        <div className="space-y-4">
          <Field
            label="house rules"
            value={draft.houseRules}
            onChange={(value) => setDraft({ ...draft, houseRules: value })}
            rows={3}
          />

          <Field
            label="refund policy"
            value={draft.refundPolicy}
            onChange={(value) => setDraft({ ...draft, refundPolicy: value })}
            rows={3}
          />

          <Field
            label="ticket terms"
            value={draft.terms}
            onChange={(value) => setDraft({ ...draft, terms: value })}
            rows={4}
            hint="shown at checkout"
          />
        </div>
      </Disclosure>
      <h4 className="font-mono text-xs font-bold">tickets and availability</h4>
      <label className="flex min-h-11 items-center gap-2">
        <input
          type="checkbox"
          checked={draft.stepFreeAccess}
          onChange={(event) => setDraft({ ...draft, stepFreeAccess: event.target.checked })}
        />
        <span className="font-mono text-micro theme-muted">step-free access</span>
      </label>

      <label className="flex min-h-11 items-start gap-2">
        <input
          type="checkbox"
          checked={draft.waitlistEnabled}
          onChange={(event) => setDraft({ ...draft, waitlistEnabled: event.target.checked })}
          className="mt-0.5"
        />
        <span className="font-mono text-micro leading-relaxed theme-muted">
          waitlist alerts enabled
          <span className="block theme-faint">
            Shows verified signup on sold-out tickets and sends one FIFO availability alert per
            person.
          </span>
        </span>
      </label>

      <div className="space-y-3">
        <p className="font-mono text-micro theme-muted tracking-wide">ticket types</p>
        {draft.ticketTypes.map((type, index) => (
          <div
            key={`${type.id}-${index}`}
            className="admin-form-row grid gap-2 border-t theme-border-faint pt-3 sm:grid-cols-[repeat(4,minmax(0,1fr))_auto]"
          >
            <Field
              label="name"
              value={type.name}
              onChange={(value) => {
                const next = [...draft.ticketTypes];
                next[index] = { ...type, name: value };
                setDraft({ ...draft, ticketTypes: next });
              }}
            />
            <Field
              label="price £"
              value={type.price}
              onChange={(value) => {
                const next = [...draft.ticketTypes];
                next[index] = { ...type, price: value };
                setDraft({ ...draft, ticketTypes: next });
              }}
            />
            <Field
              label="quantity"
              value={type.quantity}
              onChange={(value) => {
                const next = [...draft.ticketTypes];
                next[index] = { ...type, quantity: value };
                setDraft({ ...draft, ticketTypes: next });
              }}
            />
            <Field
              label="per person"
              value={type.perPersonLimit}
              onChange={(value) => {
                const next = [...draft.ticketTypes];
                next[index] = { ...type, perPersonLimit: value };
                setDraft({ ...draft, ticketTypes: next });
              }}
            />
            <AdminFormAction>
              <button
                type="button"
                disabled={draft.ticketTypes.length === 1}
                onClick={() =>
                  setDraft({
                    ...draft,
                    ticketTypes: draft.ticketTypes.filter(
                      (_, ticketIndex) => ticketIndex !== index,
                    ),
                  })
                }
                className="min-h-11 px-2 font-mono text-micro text-[var(--prose-hashtag)] hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-30"
                title={
                  draft.ticketTypes.length === 1
                    ? "An event needs at least one ticket type."
                    : "Remove this ticket type when the event is saved."
                }
              >
                remove
              </button>
            </AdminFormAction>
            <Field
              label="description"
              value={type.description}
              className="sm:col-span-2"
              onChange={(value) => {
                const next = [...draft.ticketTypes];
                next[index] = { ...type, description: value };
                setDraft({ ...draft, ticketTypes: next });
              }}
            />
            <Field
              label={`sales open (${draft.timezone})`}
              type="datetime-local"
              value={type.salesStart}
              onChange={(value) => {
                const next = [...draft.ticketTypes];
                next[index] = { ...type, salesStart: value };
                setDraft({ ...draft, ticketTypes: next });
              }}
            />
            <Field
              label={`sales close (${draft.timezone})`}
              type="datetime-local"
              value={type.salesEnd}
              onChange={(value) => {
                const next = [...draft.ticketTypes];
                next[index] = { ...type, salesEnd: value };
                setDraft({ ...draft, ticketTypes: next });
              }}
            />
            <label className="flex min-h-11 items-center gap-2 self-end font-mono text-micro theme-muted">
              <input
                type="checkbox"
                checked={type.hidden}
                onChange={(event) => {
                  const next = [...draft.ticketTypes];
                  next[index] = { ...type, hidden: event.target.checked };
                  setDraft({ ...draft, ticketTypes: next });
                }}
              />
              hidden from sale
            </label>
          </div>
        ))}
        <button
          type="button"
          onClick={() =>
            setDraft({
              ...draft,
              ticketTypes: [
                ...draft.ticketTypes,
                {
                  id: `type-${draft.ticketTypes.length + 1}`,
                  name: "",
                  description: "",
                  price: "0",
                  currency: "GBP",
                  quantity: "50",
                  perPersonLimit: "2",
                  salesStart: "",
                  salesEnd: "",
                  hidden: false,
                },
              ],
            })
          }
          className="min-h-11 rounded border theme-border px-3 font-mono text-micro font-bold hover:opacity-70"
        >
          + add ticket type
        </button>
      </div>

      <div className="flex items-center gap-3 pt-2">
        <button
          type="submit"
          disabled={saving}
          className="min-h-11 px-4 font-mono text-xs bg-foreground text-background rounded disabled:opacity-50"
        >
          {saving ? "saving…" : isNew ? "create event" : "save"}
        </button>
        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            className="min-h-11 px-2 font-mono text-xs theme-muted hover:text-foreground"
          >
            {isNew ? "cancel" : "undo my changes"}
          </button>
        ) : null}
      </div>
    </form>
  );
}
