import {
  emitDomainEvent,
  hasActiveAdminNotification,
  resolveAdminNotificationsByCategory,
} from "@/features/attendee-operations/notifications.server";
import { getMediaProcessorMode } from "@/features/media/config.server";
import { describeTransferMediaQueue } from "@/features/transfers/media-queue.server";
import {
  mediaWorkerOperationalIssues,
  type MediaWorkerOperationalIssue,
} from "@/features/transfers/media-worker-health";
import { getTransferMediaWorkerStatus } from "@/features/transfers/media-worker-status.server";

const MEDIA_WORKER_ALERT_CATEGORY = "media-worker-health";

type MediaWorkerAlertCode = MediaWorkerOperationalIssue["code"] | "inspection";
type MediaWorkerAlert = Omit<MediaWorkerOperationalIssue, "code"> & { code: MediaWorkerAlertCode };

type MediaWorkerMonitorResult = {
  state: "healthy" | "alerted" | "already-alerted";
  issues: MediaWorkerAlertCode[];
  resolved: number;
};

const ALERT_TITLES: Record<MediaWorkerAlertCode, string> = {
  backlog: "Media jobs are waiting too long",
  heartbeat: "Media worker is not reporting",
  inspection: "Media worker health check failed",
  "permanent-failure": "Media files could not be processed",
};

const alertKind = (code: MediaWorkerAlertCode) => `media.worker.${code}`;

async function inspectMediaWorker(now: Date): Promise<MediaWorkerOperationalIssue[]> {
  const [worker, queue] = await Promise.all([
    getTransferMediaWorkerStatus(),
    describeTransferMediaQueue(),
  ]);
  return mediaWorkerOperationalIssues({
    now,
    worker,
    queue: {
      ...queue,
      oldestPendingAt: queue.durableWork.oldestPendingAt,
    },
  });
}

/** Close alerts this inspection disproved. A stale heartbeat says nothing about the backlog. */
async function resolveClearedAlerts(current: Set<MediaWorkerAlertCode>): Promise<number> {
  if (current.size === 0)
    return resolveAdminNotificationsByCategory(
      MEDIA_WORKER_ALERT_CATEGORY,
      "Media worker heartbeat and queue recovered automatically.",
    );
  const codes: MediaWorkerAlertCode[] = ["inspection", "heartbeat", "backlog", "permanent-failure"];
  const cleared = codes.filter(
    (code) => !current.has(code) && !(code === "backlog" && current.has("heartbeat")),
  );
  return resolveAdminNotificationsByCategory(
    MEDIA_WORKER_ALERT_CATEGORY,
    "This media worker issue cleared automatically.",
    cleared.map(alertKind),
  );
}

async function monitorMediaWorkerHealth(now = new Date()): Promise<MediaWorkerMonitorResult> {
  let alerts: MediaWorkerAlert[];
  let inspected = true;
  try {
    alerts = getMediaProcessorMode() === "local" ? [] : await inspectMediaWorker(now);
  } catch {
    inspected = false;
    alerts = [
      {
        code: "inspection",
        severity: "warning",
        incidentKey: now.toISOString().slice(0, 10),
        body: "The media worker health check could not read its queue or heartbeat.",
      },
    ];
  }

  const issues = alerts.map((alert) => alert.code);
  const resolved = inspected ? await resolveClearedAlerts(new Set(issues)) : 0;
  let emitted = false;
  for (const alert of alerts) {
    if (await hasActiveAdminNotification(MEDIA_WORKER_ALERT_CATEGORY, alertKind(alert.code)))
      continue;
    const event = await emitDomainEvent({
      kind: alertKind(alert.code),
      deduplicationKey: `media-worker-health:${alert.code}:${alert.incidentKey}`,
      actorType: "system",
      entityRefs: { component: "media-worker" },
      severity: alert.severity,
      admin: {
        title: ALERT_TITLES[alert.code],
        body: alert.body,
        deepLink: "/admin?view=transfers",
        category: MEDIA_WORKER_ALERT_CATEGORY,
        createCase: true,
      },
    });
    emitted ||= event.created;
  }
  if (issues.length === 0) return { state: "healthy", issues, resolved };
  return { state: emitted ? "alerted" : "already-alerted", issues, resolved };
}

export { MEDIA_WORKER_ALERT_CATEGORY, monitorMediaWorkerHealth };
export type { MediaWorkerMonitorResult };
