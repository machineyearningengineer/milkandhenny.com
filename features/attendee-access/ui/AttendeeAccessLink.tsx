import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

/** Playing something, working the door, or holding up a ticket: nobody there is looking for their account. */
const HIDDEN = /^\/(admin|ticket|present|scan)(\/|$)|^\/things\//;
const ACCOUNT = /^\/(my|access)(\/|$)/;

/** A page they opened the account from as a whole document, such as their invitation, which the router never saw. */
function cameFrom(): string | null {
  const from = URL.canParse(document.referrer) ? new URL(document.referrer) : null;
  return from?.origin === window.location.origin && !ACCOUNT.test(from.pathname) ? from.href : null;
}

/** The second cord. One pull opens their account and it stays down. The next puts them back where they were. */
export function AttendeeAccessLink() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const href = useRouterState({ select: (state) => state.location.href });
  const open = ACCOUNT.test(pathname);
  const before = useRef<string | null>(null);
  useEffect(() => {
    if (!open) before.current = href;
  }, [open, href]);
  const navigate = useNavigate();
  const [pulled, setPulled] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    setPulled(false);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [pathname]);
  if (HIDDEN.test(pathname)) return null;
  const photo = pathname.split("/").filter(Boolean).length === 3 && pathname.startsWith("/pics/");
  const cord = (pathname === "/" ? 40 : 44) + (open ? 40 : 20);
  return (
    <Link
      to={open ? "/" : "/my"}
      aria-label={open ? "back to where you were" : "account"}
      title={open ? "Back to where you were" : "Account"}
      data-open={open || undefined}
      data-pulled={pulled || undefined}
      className={`lamp-toggle account-pull ${photo ? "account-pull--photo" : ""}`}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return;
        event.preventDefault();
        if (timer.current) return;
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        setPulled(true);
        timer.current = setTimeout(
          () => {
            timer.current = null;
            setPulled(false);
            const document = open && !before.current ? cameFrom() : null;
            if (document) return window.location.assign(document);
            void navigate({
              to: open ? "/" : "/my",
              // With everything after the path, so a filter or an open photo is still there.
              href: open ? (before.current ?? undefined) : undefined,
              viewTransition: reduced ? false : { types: ["account-pull"] },
            });
          },
          reduced ? 0 : 180,
        );
      }}
    >
      <span className="lamp-cord" style={{ height: cord + (pulled ? 16 : 0) }} />
      <span className="lamp-bulb account-pull-handle" aria-hidden="true">
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="12" cy="8" r="4" />
          <path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" />
        </svg>
      </span>
    </Link>
  );
}
