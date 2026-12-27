import { Link } from "@tanstack/react-router";

type PostListItemProps = {
  slug: string;
  title: string;
  date: string;
  subtitle?: string;
  readingTime: number;
  featured?: boolean;
};

/** Format a date string into "7 Feb 2026" */
function formatDate(dateStr: string) {
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? `${dateStr}T00:00:00` : dateStr;
  const d = new Date(iso);
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** Shared post list item used across editorial surfaces (home + blog index). */
export function PostListItem({
  slug,
  title,
  date,
  subtitle,
  readingTime,
  featured,
}: PostListItemProps) {
  return (
    <article className="group relative" {...(featured ? { "aria-label": "Featured post" } : {})}>
      <Link
        to="/words/$slug"
        params={{ slug }}
        preload="intent"
        className={`block border-b ${featured ? "py-9" : "py-6"} theme-border-faint hover:theme-border-strong transition-colors`}
      >
        <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1 sm:gap-4">
          <h2
            className={`font-serif text-foreground group-hover:opacity-70 transition-opacity text-balance ${
              featured ? "text-3xl sm:text-4xl leading-tight" : "text-xl sm:text-2xl leading-snug"
            }`}
          >
            {title}
          </h2>
          <span className="font-mono text-xs theme-muted shrink-0 tabular-nums whitespace-nowrap">
            {readingTime} min · {formatDate(date)}
          </span>
        </div>
        {subtitle && (
          <p className="mt-2 font-serif theme-subtle text-[0.95rem] leading-relaxed">{subtitle}</p>
        )}
      </Link>
    </article>
  );
}

export type { PostListItemProps };
