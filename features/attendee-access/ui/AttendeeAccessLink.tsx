import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

/** Nowhere near it already, playing something, or holding up a ticket: nobody there is looking for their account. */
const HIDDEN = /^\/(admin|my|access|ticket|present)(\/|$)|^\/things\//;

/** The second cord: a way into their account from the pages people browse. The logo is the way back out. */
export function AttendeeAccessLink() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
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
  const cord = (pathname === "/" ? 40 : 44) + 20;
  return (
    <Link
      to="/my"
      aria-label="account"
      title="Account"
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
            void navigate({
              to: "/my",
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
