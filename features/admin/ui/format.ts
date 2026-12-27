import { SITE_TIME_ZONE } from "@/lib/shared/config";
export function formatDate(date: string | null): string {
  if (!date) return "—";
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return "—";
  return parsed.toLocaleDateString("en-GB", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: SITE_TIME_ZONE,
  });
}

export function formatRemaining(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "expired";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 b";
  const units = ["b", "kb", "mb", "gb", "tb"];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const size = bytes / 1024 ** index;
  return `${size.toFixed(size >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
}

/** The same words on the server and in every browser, whatever their language or time zone. */
export function formatLondonDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "date unavailable"
    : date.toLocaleString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: SITE_TIME_ZONE,
      });
}

/** "12 files, 340 mb, 5d 3h left" */
export function transferFacts(transfer: {
  fileCount: number;
  totalBytes?: number;
  remainingSeconds: number;
}): string {
  return [
    `${transfer.fileCount} ${transfer.fileCount === 1 ? "file" : "files"}`,
    ...(transfer.totalBytes ? [formatBytes(transfer.totalBytes)] : []),
    `${formatRemaining(transfer.remainingSeconds)} left`,
  ].join(", ");
}
