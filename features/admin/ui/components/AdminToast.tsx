import { useEffect } from "react";

import { AdminStatus } from "./AdminStatus";

const SHOWN_FOR = 5_000;

/**
 * What just happened, over the page rather than in it, so nothing moves. Good news leaves by itself.
 * A fault stays until it is read.
 */
export function AdminToast({
  status,
  error,
  onClearStatus,
  onClearError,
}: {
  status: string;
  error: string;
  onClearStatus: () => void;
  onClearError: () => void;
}) {
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(onClearStatus, SHOWN_FOR);
    return () => window.clearTimeout(timer);
  }, [status, onClearStatus]);

  return (
    <div className="pointer-events-none fixed inset-x-4 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-50 flex flex-col items-center gap-2 font-mono text-xs sm:bottom-6">
      {/* Always in the page, so a screen reader is already listening when the words arrive. */}
      <div role="status" className="max-w-full">
        {status ? (
          <p className="pointer-events-auto rounded border theme-border-strong bg-background px-4 py-3 shadow-lg [overflow-wrap:anywhere]">
            <AdminStatus tone="positive">{status}</AdminStatus>
          </p>
        ) : null}
      </div>
      <div role="alert" className="max-w-full">
        {error ? (
          <p className="pointer-events-auto flex items-center gap-3 rounded border border-[var(--status-danger)] bg-background pl-4 shadow-lg [overflow-wrap:anywhere]">
            <AdminStatus tone="danger" className="py-3">
              {error}
            </AdminStatus>
            <button
              type="button"
              onClick={onClearError}
              aria-label="Close this message"
              className="min-h-11 min-w-11 shrink-0 hover:opacity-70"
            >
              ×
            </button>
          </p>
        ) : null}
      </div>
    </div>
  );
}
