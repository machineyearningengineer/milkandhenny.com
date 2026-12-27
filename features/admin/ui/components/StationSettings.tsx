import { Disclosure, DisclosureSummary } from "@/components/Disclosure";
import type { EventRecord } from "@/features/events/types";
import type { CheckpointRecord } from "@/features/tickets/checkpoint-types";
import { InlineEdit } from "./InlineEdit";

/** What one place gives out: its name, how many each ticket gets, and how a scan counts. */
export function StationSettings({
  event,
  station,
  usage,
  busy,
  onSave,
  onRemove,
}: {
  event: EventRecord;
  station: CheckpointRecord;
  usage?: { unitsUsed: number; ticketsServed: number };
  busy: boolean;
  onSave: (change: (saved: CheckpointRecord) => Partial<CheckpointRecord>, success: string) => void;
  onRemove: () => void;
}) {
  const special = event.ticketTypes.filter(
    (type) =>
      station.allowances[type.id] !== undefined &&
      station.allowances[type.id] !== station.defaultAllowance,
  );
  return (
    <div className="max-w-xl divide-y theme-divide border-y theme-border font-mono text-xs">
      <Row label="called">
        <InlineEdit
          label="Name of this place"
          value={station.name}
          maxLength={60}
          onSave={(name) => onSave(() => ({ name }), `Now called ${name}`)}
        />
      </Row>
      <Row label="each ticket gets">
        <InlineEdit
          type="number"
          label={`How many each ticket gets at ${station.name}`}
          value={String(station.defaultAllowance)}
          onSave={(value) =>
            onSave(() => ({ defaultAllowance: Number(value) }), `${value} for each ticket`)
          }
        />
      </Row>
      {event.ticketTypes.length > 1 ? (
        <Disclosure>
          <DisclosureSummary className="flex min-h-12 items-center">
            {special.length
              ? special.map((type) => `${type.name} gets ${station.allowances[type.id]}`).join(", ")
              : "more or fewer for some tickets"}
          </DisclosureSummary>
          <div className="pb-3">
            {event.ticketTypes.map((type) => (
              <Row key={type.id} label={type.name}>
                <InlineEdit
                  type="number"
                  label={`How many a ${type.name} ticket gets at ${station.name}`}
                  value={String(station.allowances[type.id] ?? station.defaultAllowance)}
                  onSave={(value) =>
                    onSave(
                      (saved) => ({
                        allowances: { ...saved.allowances, [type.id]: Number(value) },
                      }),
                      `${value} for each ${type.name} ticket`,
                    )
                  }
                />
              </Row>
            ))}
          </div>
        </Disclosure>
      ) : null}
      <label className="flex min-h-12 cursor-pointer items-center justify-between gap-4">
        let helpers give several at once
        <input
          type="checkbox"
          checked={station.multiScan}
          onChange={(change) => {
            const multiScan = change.target.checked;
            onSave(
              () => ({ multiScan }),
              multiScan ? "Helpers pick how many" : "One for each scan",
            );
          }}
        />
      </label>
      <Row
        label={
          usage?.unitsUsed
            ? `${usage.unitsUsed} given out, to ${usage.ticketsServed} ${usage.ticketsServed === 1 ? "ticket" : "tickets"}`
            : "nothing given out yet"
        }
      >
        <button
          type="button"
          disabled={busy}
          onClick={onRemove}
          className="min-h-11 text-[var(--status-danger)] underline underline-offset-4 hover:opacity-70 disabled:opacity-50"
        >
          remove
        </button>
      </Row>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-4">
      <span className="theme-muted">{label}</span>
      {children}
    </div>
  );
}
