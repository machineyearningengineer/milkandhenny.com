"use client";

import { SITE_TIME_ZONE } from "@/lib/shared/config";
import { AppSelect } from "@/components/AppSelect";
import type { ShareLink, ShareStateFilter } from "../types";
import { AdminStatus } from "../../components/AdminStatus";

function isExpiredShare(link: ShareLink): boolean {
  return new Date(link.expiresAt).getTime() <= Date.now();
}

type WordShareSectionProps = {
  shares: ShareLink[];
  filteredShares: ShareLink[];
  shareStateFilter: ShareStateFilter;
  newShareExpiryDays: number;
  shareExpiryOptions: readonly number[];
  onShareStateFilterChange: (value: ShareStateFilter) => void;
  onNewShareExpiryDaysChange: (value: number) => void;
  onCreateShare: () => void;
  onCopyShareLink: (link: ShareLink) => void;
  onRotateShare: (link: ShareLink) => void;
  onExtendShare: (link: ShareLink) => void;
  onToggleSharePin: (link: ShareLink) => void;
  onRevokeShare: (link: ShareLink) => void;
};

export function WordShareSection({
  shares,
  filteredShares,
  shareStateFilter,
  newShareExpiryDays,
  shareExpiryOptions,
  onShareStateFilterChange,
  onNewShareExpiryDaysChange,
  onCreateShare,
  onCopyShareLink,
  onRotateShare,
  onExtendShare,
  onToggleSharePin,
  onRevokeShare,
}: WordShareSectionProps) {
  return (
    <div className="space-y-4 rounded-md border theme-border p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-mono text-xs theme-muted">share links</h2>
        <div className="flex flex-wrap items-center gap-2">
          <label className="font-mono text-micro theme-muted" htmlFor="share-expiry-days">
            expires
          </label>
          <AppSelect
            id="share-expiry-days"
            value={newShareExpiryDays}
            onValueChange={(value) => onNewShareExpiryDaysChange(Number(value))}
            className="min-h-11 rounded-lg px-3"
            options={shareExpiryOptions.map((days) => ({ value: days, label: `${days}d` }))}
          />
          <button
            type="button"
            onClick={onCreateShare}
            className="min-h-11 rounded border theme-border px-3 font-mono text-xs"
          >
            create share link
          </button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {(["all", "active", "expired", "revoked"] as const).map((state) => (
          <button
            key={state}
            type="button"
            onClick={() => onShareStateFilterChange(state)}
            className={`min-h-11 font-mono text-xs px-3 py-1 rounded border transition-colors ${
              shareStateFilter === state
                ? "border-[var(--foreground)] text-[var(--foreground)]"
                : "theme-border theme-muted hover:text-[var(--foreground)]"
            }`}
          >
            {state}
          </button>
        ))}
      </div>
      <div className="space-y-2">
        {filteredShares.length === 0 ? (
          <p className="font-mono text-xs theme-muted">
            {shares.length === 0 ? "no share links" : "no links match this filter"}
          </p>
        ) : (
          filteredShares.map((link) => {
            const isExpired = isExpiredShare(link);
            const isRevoked = !!link.revokedAt;
            const canManagePin = !isExpired && !isRevoked;
            const statusLabel = isRevoked ? "revoked" : isExpired ? "expired" : "active";
            return (
              <div key={link.id} className="border theme-border rounded p-3">
                <p className="font-mono text-xs">{link.id}</p>
                <p className="font-mono text-micro theme-muted mt-1">
                  expires{" "}
                  {new Date(link.expiresAt).toLocaleString("en-GB", { timeZone: SITE_TIME_ZONE })},{" "}
                  <AdminStatus tone={statusLabel === "active" ? "positive" : "neutral"}>
                    {statusLabel}
                  </AdminStatus>
                  , {link.pinRequired ? "pin on" : "pin off"}
                </p>
                <div className="mt-3 flex flex-wrap gap-2 font-mono text-xs">
                  {!isRevoked ? (
                    <button
                      type="button"
                      onClick={() => onCopyShareLink(link)}
                      className="inline-flex min-h-11 items-center px-1 underline"
                    >
                      copy link
                    </button>
                  ) : null}
                  {!isRevoked ? (
                    <button
                      type="button"
                      onClick={() => onRotateShare(link)}
                      className="inline-flex min-h-11 items-center px-1 underline"
                    >
                      {isExpired ? "reissue + extend" : "reissue url"}
                    </button>
                  ) : null}
                  {!isRevoked ? (
                    <button
                      type="button"
                      onClick={() => onExtendShare(link)}
                      className="inline-flex min-h-11 items-center px-1 underline"
                    >
                      extend
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => onToggleSharePin(link)}
                    disabled={!canManagePin}
                    className="inline-flex min-h-11 items-center px-1 underline disabled:no-underline disabled:opacity-50"
                    title={
                      canManagePin ? undefined : "PIN can only be changed while the link is active."
                    }
                  >
                    {link.pinRequired ? "remove pin" : "require pin"}
                  </button>
                  {!isRevoked ? (
                    <button
                      type="button"
                      onClick={() => onRevokeShare(link)}
                      className="inline-flex min-h-11 items-center px-1 text-[var(--prose-hashtag)]"
                    >
                      revoke
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
