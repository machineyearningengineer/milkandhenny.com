import type { ReactNode } from "react";

export type AdminStatusTone = "positive" | "attention" | "danger" | "neutral";

const TONE_CLASSES: Record<AdminStatusTone, string> = {
  positive: "text-[var(--status-positive)]",
  attention: "text-[var(--status-attention)]",
  danger: "text-[var(--status-danger)]",
  neutral: "theme-muted",
};

const DANGER_STATE =
  /\b(fail(?:ed|ure|ures|ing)?|errors?|unavailable|invalid|blocked|rejected|bounced|complained|critical|stale|overdue)\b/;
const ATTENTION_STATE =
  /\b(pending|processing|publishing|queued|leased|scheduled|draft|paused|checking|warnings?|degraded|retrying|investigating|unread|awaiting|waiting|preparing|invited|held|partial|contended|rate limited)\b/;
const POSITIVE_STATE =
  /\b(active|available|healthy|ready|resolved|delivered|accepted|published|live|open|enabled|sent|complete|completed|committed|verified|valid|claimed|approved|connected|confirmed|settled|synchronized|succeeded|success|usable)\b/;

export function adminToneForStatus(status: string | null | undefined): AdminStatusTone {
  const normalized = status?.trim().toLowerCase() ?? "";
  if (DANGER_STATE.test(normalized)) return "danger";
  if (ATTENTION_STATE.test(normalized)) return "attention";
  if (POSITIVE_STATE.test(normalized)) return "positive";
  return "neutral";
}

export function adminToneTextClass(tone: AdminStatusTone): string {
  return TONE_CLASSES[tone];
}

export function AdminStatus({
  children,
  tone,
  className = "",
}: {
  children: ReactNode;
  tone: AdminStatusTone;
  className?: string;
}) {
  return <span className={`${TONE_CLASSES[tone]} ${className}`}>{children}</span>;
}
