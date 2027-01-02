import { readAdminMemory } from "../admin-memory";
import { AppSelect } from "@/components/AppSelect";
import { GUEST_FILTERS, type GuestCriteria } from "@/features/invitation/guest-list";
import { INVITATION_DESIGNS } from "@/features/invitation/types";

export const defaults: GuestCriteria = {
  filter: "all",
  role: "all",
  design: "all",
  signature: "all",
  from: "",
  to: "",
  sort: "needs-you",
};
const roles = [
  { value: "all", label: "all guests and +1s" },
  { value: "primary", label: "primary guests only" },
  { value: "plus", label: "+1s only" },
] as const;
const signatures = [
  { value: "all", label: "all signatures" },
  { value: "signed", label: "with signature" },
  { value: "unsigned", label: "without signature" },
  { value: "drawn", label: "drawn signature" },
  { value: "typed", label: "typed signature" },
] as const;
const designs = [
  { value: "all", label: "all invitations" },
  ...INVITATION_DESIGNS.map((value) => ({ value, label: value })),
];

/** The filters that are on, in words. They come back between visits, so the list has to say so. */
export function activeFilters(value: GuestCriteria): string[] {
  const picked = (options: readonly { value: string; label: string }[], choice: string) =>
    choice === "all" ? undefined : options.find((option) => option.value === choice)?.label;
  return [
    picked(roles, value.role),
    picked(designs, value.design),
    picked(signatures, value.signature),
    value.from && `from ${value.from}`,
    value.to && `to ${value.to}`,
  ].filter((label): label is string => Boolean(label));
}

export function readGuestFilters(key: string): GuestCriteria {
  try {
    const saved = JSON.parse(readAdminMemory(key) ?? "null");
    if (!saved) return defaults;
    const date = (value: unknown) =>
      typeof value === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value))
        ? value
        : "";
    return {
      filter: GUEST_FILTERS.includes(saved.filter) ? saved.filter : "all",
      role: roles.find((v) => v.value === saved.role)?.value ?? "all",
      design: designs.find((v) => v.value === saved.design)?.value ?? "all",
      signature: signatures.find((v) => v.value === saved.signature)?.value ?? "all",
      from: date(saved.from),
      to: date(saved.to),
      sort: ["needs-you", "newest", "name"].includes(saved.sort) ? saved.sort : "needs-you",
    };
  } catch {
    return defaults;
  }
}

export function GuestFilters({
  value,
  update,
}: {
  value: GuestCriteria;
  update: (patch: Partial<GuestCriteria>) => void;
}) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <AppSelect
        ariaLabel="Guest type"
        options={roles}
        value={value.role}
        onValueChange={(role) => update({ role: role as GuestCriteria["role"] })}
      />
      <AppSelect
        ariaLabel="Invitation version"
        options={designs}
        value={value.design}
        onValueChange={(design) => update({ design })}
      />
      <AppSelect
        ariaLabel="Signature"
        options={signatures}
        value={value.signature}
        onValueChange={(signature) =>
          update({ signature: signature as GuestCriteria["signature"] })
        }
      />
      {(["from", "to"] as const).map((field) => (
        <label key={field} className="flex items-center gap-2 font-mono text-micro theme-muted">
          RSVP {field}
          <input
            className="min-h-11 rounded border theme-border bg-transparent px-2 text-sm text-foreground"
            type="date"
            value={value[field]}
            onChange={(e) => update({ [field]: e.target.value })}
          />
        </label>
      ))}
    </div>
  );
}
