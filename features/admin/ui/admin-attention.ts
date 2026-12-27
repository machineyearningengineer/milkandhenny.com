import type { SystemCapabilities } from "@/features/system/capabilities";
import type { AdminDestination } from "./admin-places";

export type ContentSnapshot = {
  blog: {
    totalPosts: number;
    featuredPosts: number;
    postsWithImages: number;
    totalReadingMinutes: number;
    latestPostDate: string | null;
  };
  gallery: {
    totalAlbums: number;
    totalPhotos: number;
    albumsWithoutDescription: number;
    invalidAlbumCount: number;
    latestAlbumDate: string | null;
  };
};

export type OperationsSnapshot = SystemCapabilities & {
  emailOutbox: {
    available: boolean;
    pending: number;
    processing: number;
    accepted: number;
    failed: number;
    recentlyFailed: number;
    cancelled: number;
    delivered: number;
    awaitingProviderFeedback: number;
    oldestPendingAt: string | null;
    latestDeliveryEventAt: string | null;
  };
  mediaQueue: {
    available: boolean;
    enabled: boolean;
    queued: number;
    leased: number;
    permanentFailures: number;
    backlogAgeMs: number | null;
    reason?: string;
  };
  securityWarnings: string[];
};

export type AttentionItem = {
  id: string;
  title: string;
  detail: string;
  destination: AdminDestination;
  actionLabel: string;
};

const STALE_QUEUE_MS = 15 * 60_000;

export function getAdminAttentionItems(
  content: ContentSnapshot | null,
  system: OperationsSnapshot | null,
  unresolvedByCategory: Record<string, number> = {},
): AttentionItem[] {
  const items: AttentionItem[] = [];

  for (const capability of system?.capabilities ?? []) {
    if (capability.status === "available" || capability.status === "disabled") continue;
    if (!capability.required) continue;
    items.push({
      id: `capability:${capability.id}`,
      title: `${capability.label} is ${capability.status}`,
      detail: capability.detail,
      destination: { section: "system" },
      actionLabel: "inspect service health",
    });
  }

  if ((content?.gallery.invalidAlbumCount ?? 0) > 0) {
    items.push({
      id: "content:invalid-albums",
      title: `${content?.gallery.invalidAlbumCount} invalid ${content?.gallery.invalidAlbumCount === 1 ? "album" : "albums"}`,
      detail: "Run the content audit to see the exact validation failures.",
      destination: { section: "content" },
      actionLabel: "open content audit",
    });
  }

  const emailDeliveryIssues = unresolvedByCategory["email-delivery"] ?? 0;
  if (emailDeliveryIssues > 0) {
    items.push({
      id: "email:delivery-attention",
      title: `${emailDeliveryIssues} email delivery ${emailDeliveryIssues === 1 ? "issue needs" : "issues need"} review`,
      detail: "A current delivery block or failed delivery needs an administrator.",
      destination: {
        section: "communications",
        communicationTab: "delivery",
      },
      actionLabel: "review delivery issue",
    });
  }

  const gaveUp = system?.emailOutbox.recentlyFailed ?? 0;
  if (gaveUp > 0) {
    items.push({
      id: "email:gave-up",
      title: `${gaveUp} ${gaveUp === 1 ? "email" : "emails"} didn't send`,
      detail: "In the last two days. They won't be tried again by themselves.",
      destination: {
        section: "communications",
        communicationTab: "delivery",
        emailStatus: "failed",
      },
      actionLabel: "see which",
    });
  }

  if ((system?.emailOutbox.awaitingProviderFeedback ?? 0) > 0) {
    items.push({
      id: "email:delivery-events",
      title: "Email delivery signals are missing",
      detail: `${system?.emailOutbox.awaitingProviderFeedback} provider-accepted message${system?.emailOutbox.awaitingProviderFeedback === 1 ? " has" : "s have"} no delivery event after 15 minutes.`,
      destination: { section: "communications", communicationTab: "delivery" },
      actionLabel: "inspect provider delivery signals",
    });
  }

  const oldestPendingAt = system?.emailOutbox.oldestPendingAt
    ? Date.parse(system.emailOutbox.oldestPendingAt)
    : Number.NaN;
  if (
    (system?.emailOutbox.pending ?? 0) > 0 &&
    Number.isFinite(oldestPendingAt) &&
    Date.now() - oldestPendingAt > STALE_QUEUE_MS
  ) {
    items.push({
      id: "email:stale",
      title: "Email queue is delayed",
      detail: `The oldest of ${system?.emailOutbox.pending} pending messages has waited more than 15 minutes.`,
      destination: {
        section: "communications",
        communicationTab: "delivery",
        emailStatus: "pending",
      },
      actionLabel: "open pending queue",
    });
  }

  if (system?.mediaQueue && !system.mediaQueue.available) {
    items.push({
      id: "media:unavailable",
      title: "Media queue status is unavailable",
      detail: system.mediaQueue.reason ?? "The queue could not be inspected.",
      destination: { section: "transfers" },
      actionLabel: "inspect media queue",
    });
  }

  if ((system?.mediaQueue.permanentFailures ?? 0) > 0) {
    items.push({
      id: "media:failed",
      title: `${system?.mediaQueue?.permanentFailures} media ${system?.mediaQueue?.permanentFailures === 1 ? "job needs" : "jobs need"} attention`,
      detail: "These jobs exhausted automatic retries.",
      destination: { section: "transfers" },
      actionLabel: "review failed media jobs",
    });
  }

  if ((system?.mediaQueue.backlogAgeMs ?? 0) > STALE_QUEUE_MS) {
    items.push({
      id: "media:stale",
      title: "Media processing is delayed",
      detail: `The oldest queued job has waited more than 15 minutes. ${system?.mediaQueue?.queued ?? 0} jobs are queued.`,
      destination: { section: "transfers" },
      actionLabel: "open media backlog",
    });
  }

  for (const [index, warning] of (system?.securityWarnings ?? []).entries()) {
    items.push({
      id: `security:${index}:${warning}`,
      title: "Security configuration needs attention",
      detail: warning,
      destination: { section: "system" },
      actionLabel: "review security configuration",
    });
  }

  return items;
}
