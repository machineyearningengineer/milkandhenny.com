import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";

import { useActionDialog } from "@/hooks/useActionDialog";
import { EmailAddressNotice } from "@/components/EmailAddressNotice";
import { rememberBrowserProfile } from "@/lib/client/browser-profile";
import { resetAuthenticatedData } from "@/lib/client/reset-authenticated-data";
import {
  cancelTicketOperationFn,
  resendTicketOperationFn,
} from "@/features/attendee-operations/ticket-operations.functions";
import {
  removeAttendeeEmailFn,
  requestAttendeeAccessFn,
  signOutAttendeeFn,
  updateAttendeeNameFn,
} from "../access.functions";
import type { AttendeeAccount } from "../types";
import { QuickCheck } from "./QuickCheck";
import { SecuritySettingsPanel } from "./SecuritySettingsPanel";
import { AchievementList } from "@/features/achievements/ui/AchievementCollection";
import { myAccountQuery } from "../account.queries";
import {
  AttendeeOperationRow,
  creditMoney,
  Credits,
  EventList,
  eventGroups,
  FileTransfers,
  Games,
  isPast,
  NextEvent,
  Pitches,
  StaffAccess,
} from "./AccountSections";

declare module "@tanstack/react-router" {
  interface HistoryState {
    insideAccount?: boolean;
  }
}

/** The steps inside the page. The address carries only which one, so each can be reopened and Back undoes it. */
export const ACCOUNT_STEPS = {
  past: "Past parties",
  moves: "Tickets on the move",
  credit: "Your credit",
  achievements: "Achievements",
  games: "Games",
  pitches: "Pitches",
  files: "Files you sent",
  staff: "Staff",
  "signing-in": "Signing in",
  passkey: "Passkey",
  authenticator: "Authenticator app",
  you: "Name and email",
} as const;
export type AccountStep = keyof typeof ACCOUNT_STEPS;

export function accountStep(value: unknown): AccountStep | undefined {
  return typeof value === "string" && Object.hasOwn(ACCOUNT_STEPS, value)
    ? (value as AccountStep)
    : undefined;
}

const INSIDE_SECURITY: readonly string[] = ["passkey", "authenticator"];

/** One line on the way in: what it is, and how it stands. */
function Row({ step, value }: { step: AccountStep; value: ReactNode }) {
  return (
    <li>
      <Link
        to="/my"
        search={{ show: step }}
        state={{ insideAccount: true }}
        // Everything is already here. Preloading would ask the server who they are on every touch.
        preload={false}
        className="flex min-h-12 items-center justify-between gap-4 font-mono text-sm hover:opacity-70"
      >
        <span>{ACCOUNT_STEPS[step]}</span>
        <span className="min-w-0 truncate theme-muted">{value}</span>
      </Link>
    </li>
  );
}

const FIELD =
  "mt-2 min-h-12 w-full border theme-border-strong bg-background px-3 font-mono text-base";

export function MyAccountPage({
  show: asked,
  passkey: passkeyId,
}: {
  show?: AccountStep;
  passkey?: string;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: accountView } = useSuspenseQuery(myAccountQuery);
  const { account, security } = accountView;
  const { confirm: confirmAction, dialog: actionDialog } = useActionDialog();
  const [name, setName] = useState(account.name ?? "");
  const [newEmail, setNewEmail] = useState("");
  const [stepUpRequiredFromCommand, setEmailStepUpRequired] = useState(false);
  const emailStepUpRequired = accountView.emailStepUpRequired || stepUpRequiredFromCommand;
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [now] = useState(() => Date.now());
  const heading = useRef<HTMLHeadingElement>(null);

  const passkey = security.passkeys.find((item) => item.id === passkeyId);
  // One that has since been removed lands on the list of them.
  const show = asked === "passkey" && !passkey ? "signing-in" : asked;
  const shown = useRef(show);
  const [firstShown] = useState(show);
  const [arriving, setArriving] = useState(true);
  if (arriving && show !== firstShown) setArriving(false);
  useEffect(() => {
    if (shown.current === show) return;
    shown.current = show;
    setMessage("");
    setChecking(false);
    heading.current?.focus({ preventScroll: true });
  }, [show]);

  function open(step: AccountStep, passkey?: string) {
    void navigate({ to: "/my", search: { show: step, passkey }, state: { insideAccount: true } });
  }
  function back() {
    // Only step back over an entry this page added. Somebody who opened the link itself has none.
    if (router.state.location.state.insideAccount) router.history.back();
    else
      void navigate({
        to: "/my",
        search: { show: show && INSIDE_SECURITY.includes(show) ? "signing-in" : undefined },
        replace: true,
      });
  }

  useEffect(() => {
    if (account.name) rememberBrowserProfile({ name: account.name });
  }, [account.name]);

  async function saveName(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const result = await updateAttendeeNameFn({ data: { name } });
      setMessage(result.ok ? "Saved." : result.error);
      if (result.ok && result.value.name) {
        queryClient.setQueryData(myAccountQuery.queryKey, (current) =>
          current
            ? { ...current, account: { ...current.account, name: result.value.name } }
            : current,
        );
        rememberBrowserProfile({ name: result.value.name });
      }
    } catch {
      setMessage("The preferred name could not be updated. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  /** Changing an email needs a recent sign-in, done here so they can carry straight on. */
  function checkFirst() {
    setMessage("");
    setEmailStepUpRequired(true);
    setChecking(true);
  }

  async function addEmail(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const result = await requestAttendeeAccessFn({
        data: { email: newEmail, purpose: "add-email", returnTo: "/my" },
      });
      if (!result.ok && result.status === 403) return checkFirst();
      setMessage(
        result.ok ? "Check the new address and verify it within 15 minutes." : result.error,
      );
    } catch {
      setMessage("The verification email could not be sent. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    setSigningOut(true);
    setMessage("");
    try {
      await signOutAttendeeFn();
      await navigate({ to: "/access", search: { returnTo: "/my" }, replace: true });
      await resetAuthenticatedData(router);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not sign out");
      setBusy(false);
      setSigningOut(false);
    }
  }

  async function removeEmail(email: AttendeeAccount["emails"][number]) {
    if (emailStepUpRequired) return checkFirst();
    if (
      !(await confirmAction({
        eyebrow: "sign-in security",
        title: `Remove ${email.masked}?`,
        description:
          "This address will stop working for sign-in. Your tickets, orders, and permissions stay with your account. You will be signed out on every device.",
        confirmLabel: "remove email",
        intent: "danger",
      }))
    ) {
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const result = await removeAttendeeEmailFn({ data: { identifierId: email.id } });
      if (!result.ok && result.status === 403) {
        setBusy(false);
        return checkFirst();
      }
      if (!result.ok) throw new Error(result.error);
      await navigate({ to: "/access", search: { returnTo: "/my" }, replace: true });
      await resetAuthenticatedData(router);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The sign-in email could not be removed");
      setBusy(false);
    }
  }

  async function cancelOperation(kind: "assignment" | "transfer" | "return", operationId: string) {
    setBusy(true);
    setMessage("");
    try {
      const result = await cancelTicketOperationFn({ data: { kind, operationId } });
      if (!result.ok) setMessage(result.error);
      else {
        setMessage(kind === "return" ? "Return request cancelled." : "Invitation cancelled.");
        queryClient.setQueryData(myAccountQuery.queryKey, (current) => {
          if (!current) return current;
          const key =
            kind === "assignment"
              ? "outgoingAssignments"
              : kind === "transfer"
                ? "outgoingTransfers"
                : "returnRequests";
          return {
            ...current,
            account: {
              ...current.account,
              ticketOperations: {
                ...current.account.ticketOperations,
                [key]: current.account.ticketOperations[key].map((item) =>
                  item.id === operationId ? { ...item, status: "cancelled" } : item,
                ),
              },
            },
          };
        });
      }
    } catch {
      setMessage("That ticket action could not be cancelled. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function resendOperation(kind: "assignment" | "transfer", operationId: string) {
    setBusy(true);
    setMessage("");
    try {
      const result = await resendTicketOperationFn({ data: { kind, operationId } });
      if (!result.ok) setMessage(result.error);
      else {
        setMessage("Invitation resent.");
        queryClient.setQueryData(myAccountQuery.queryKey, (current) => {
          if (!current || !result.value.expiresAt) return current;
          const key = kind === "assignment" ? "outgoingAssignments" : "outgoingTransfers";
          return {
            ...current,
            account: {
              ...current.account,
              ticketOperations: {
                ...current.account.ticketOperations,
                [key]: current.account.ticketOperations[key].map((item) =>
                  item.id === operationId ? { ...item, expiresAt: result.value.expiresAt } : item,
                ),
              },
            },
          };
        });
      }
    } catch {
      setMessage("The invitation could not be resent. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  const groups = eventGroups(account);
  const past = groups.filter((group) => isPast(group, now));
  const next = groups
    .filter((group) => !isPast(group, now))
    .toSorted((a, b) => (a.startsAt ?? "9").localeCompare(b.startsAt ?? "9"));
  const moves = account.ticketOperations;
  const moving = [
    ...moves.incomingAssignments,
    ...moves.incomingTransfers,
    ...moves.outgoingAssignments,
    ...moves.outgoingTransfers,
    ...moves.returnRequests,
  ];
  const pending = moving.filter((item) => item.status === "pending").length;
  const unlocked = account.achievements.filter((item) => item.unlockedAt).length;
  const plays = account.gameStats.reduce((sum, game) => sum + game.plays, 0);
  const firstName = account.name?.trim().split(/\s+/)[0];
  const title =
    show === "passkey"
      ? passkey!.label
      : show
        ? ACCOUNT_STEPS[show]
        : firstName
          ? `Hi, ${firstName}.`
          : "Your account";

  const steps: Partial<Record<AccountStep, ReactNode>> = {
    past: <EventList groups={past} />,
    moves: (
      <ul className="mt-6 divide-y theme-divide border-y theme-border">
        {account.ticketOperations.outgoingAssignments.map((item) => (
          <AttendeeOperationRow
            key={item.id}
            label="assignment sent"
            item={item}
            busy={busy}
            onCancel={() => void cancelOperation("assignment", item.id)}
            onResend={() => void resendOperation("assignment", item.id)}
          />
        ))}
        {account.ticketOperations.outgoingTransfers.map((item) => (
          <AttendeeOperationRow
            key={item.id}
            label="transfer sent"
            item={item}
            busy={busy}
            onCancel={() => void cancelOperation("transfer", item.id)}
            onResend={() => void resendOperation("transfer", item.id)}
          />
        ))}
        {account.ticketOperations.incomingAssignments.map((item) => (
          <AttendeeOperationRow key={item.id} label="incoming assignment" item={item} busy={busy} />
        ))}
        {account.ticketOperations.incomingTransfers.map((item) => (
          <AttendeeOperationRow key={item.id} label="incoming transfer" item={item} busy={busy} />
        ))}
        {account.ticketOperations.returnRequests.map((item) => (
          <AttendeeOperationRow
            key={item.id}
            label="ticket return"
            item={item}
            busy={busy}
            onCancel={item.canCancel ? () => void cancelOperation("return", item.id) : undefined}
          />
        ))}
      </ul>
    ),
    credit: <Credits credits={account.credits} />,
    achievements: (
      <div className="mt-6">
        <AchievementList achievements={account.achievements} />
      </div>
    ),
    games: <Games history={account.gameHistory} stats={account.gameStats} />,
    pitches: <Pitches pitches={account.pitches} />,
    files: <FileTransfers transfers={account.fileTransfers} />,
    staff: <StaffAccess access={account.access} />,
    you: checking ? (
      <QuickCheck
        returnTo="/my?show=you"
        onCancel={() => setChecking(false)}
        onDone={() => {
          setChecking(false);
          setEmailStepUpRequired(false);
          setMessage("That's you. Carry on.");
        }}
      />
    ) : (
      <>
        <form onSubmit={saveName} className="mt-6">
          <label htmlFor="account-name" className="block font-mono text-xs">
            Your name
          </label>
          <input
            id="account-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={120}
            required
            autoComplete="name"
            className={FIELD}
          />
          <p className="mt-2 font-mono text-micro theme-muted">
            The names on your tickets and in games stay as they are.
          </p>
          <button
            type="submit"
            disabled={busy || name.trim() === (account.name ?? "")}
            className="mh-action mh-action--primary mt-4 w-full disabled:opacity-45"
          >
            save
          </button>
        </form>
        <h2 className="mt-10 font-serif text-2xl">Your emails</h2>
        <ul className="mt-2">
          {account.emails.map((email) => (
            <li key={email.id} className="flex min-h-14 items-center justify-between gap-4 py-2">
              <span className="min-w-0 break-all font-mono text-sm">{email.masked}</span>
              {account.emails.length > 1 ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void removeEmail(email)}
                  aria-label={`remove ${email.masked}`}
                  className="mh-action mh-action--danger disabled:opacity-45"
                >
                  remove
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        {emailStepUpRequired ? (
          <button
            type="button"
            disabled={busy}
            onClick={checkFirst}
            className="mh-action mh-action--secondary mt-4 w-full"
          >
            add another email
          </button>
        ) : (
          <form onSubmit={addEmail} className="mt-5">
            <label htmlFor="new-email" className="block font-mono text-xs">
              Add another, if your tickets go to more than one
            </label>
            <input
              id="new-email"
              type="email"
              value={newEmail}
              onChange={(event) => setNewEmail(event.target.value)}
              required
              autoComplete="email"
              className={FIELD}
            />
            <EmailAddressNotice email={newEmail} onAcceptSuggestion={setNewEmail} />
            <button
              type="submit"
              disabled={busy}
              className="mh-action mh-action--secondary mt-4 w-full disabled:opacity-45"
            >
              send a link to it
            </button>
          </form>
        )}
      </>
    ),
  };

  return (
    <main
      id="main"
      data-arriving={arriving || undefined}
      className="mx-auto min-h-screen w-full max-w-md px-6 pb-14 pt-6"
    >
      {/* The way back takes the logo's place, so there is only ever one thing up here to press. */}
      {show ? (
        <button
          type="button"
          onClick={back}
          className="inline-flex min-h-11 items-center font-mono text-xs theme-muted transition-colors hover:text-foreground"
        >
          ← {INSIDE_SECURITY.includes(show) ? "signing in" : "account"}
        </button>
      ) : (
        <Link
          to="/"
          className="inline-flex min-h-11 items-center font-mono text-sm font-bold hover:opacity-70"
        >
          milk &amp; henny
        </Link>
      )}
      <div key={show ?? "home"} className="account-step">
        <h1
          ref={heading}
          tabIndex={-1}
          className="mt-8 break-words font-serif text-4xl outline-none"
        >
          {title}
        </h1>
        {/* Two emails can mean two accounts, and an empty list reads as something lost unless it says whose it is. */}
        {(!show || show === "signing-in") && account.emails[0] ? (
          <p className="mt-2 break-all font-mono text-xs theme-muted">
            Signed in as {account.emails[0].masked}
          </p>
        ) : null}
        {show && (show === "signing-in" || INSIDE_SECURITY.includes(show)) ? null : show ? (
          steps[show]
        ) : (
          <>
            {next[0] ? <NextEvent group={next[0]} /> : null}
            {next.length > 1 ? <EventList groups={next.slice(1)} /> : null}
            {groups.length === 0 ? (
              <p className="mt-3 font-mono text-xs theme-muted">
                No tickets yet. Ones bought with your email show up here. If a friend bought yours,
                open its link and press “this is my ticket”.
              </p>
            ) : null}
            <ul className="mt-6 border-t theme-border pt-3">
              {past.length ? <Row step="past" value={past.length} /> : null}
              {moving.length ? (
                <Row step="moves" value={pending ? `${pending} waiting` : "All done"} />
              ) : null}
              {account.credits.length ? (
                <Row step="credit" value={creditMoney(account.credits)} />
              ) : null}
              {account.achievements.length ? (
                <Row step="achievements" value={`${unlocked} of ${account.achievements.length}`} />
              ) : null}
              {account.gameHistory.length ? <Row step="games" value={`${plays} played`} /> : null}
              {account.pitches.length ? (
                <Row step="pitches" value={account.pitches.length} />
              ) : null}
              {account.fileTransfers.canCreate ? (
                <Row
                  step="files"
                  value={
                    account.fileTransfers.available ? account.fileTransfers.items.length : "Send"
                  }
                />
              ) : null}
              {account.access.length ? <Row step="staff" value={account.access.length} /> : null}
              <Row
                step="signing-in"
                value={security.passkeys.length ? "No code needed" : "Skip the code"}
              />
              <Row step="you" value={account.name || "Add your name"} />
            </ul>
            <button
              type="button"
              disabled={busy}
              aria-busy={signingOut}
              onClick={() => void signOut()}
              className="mt-6 inline-flex min-h-11 items-center font-mono text-sm underline underline-offset-4 theme-muted hover:opacity-70 disabled:opacity-45"
            >
              {signingOut ? "Signing out" : "Sign out"}
            </button>
          </>
        )}
      </div>
      {show === "signing-in" || show === "passkey" || show === "authenticator" ? (
        <SecuritySettingsPanel
          step={show}
          passkeys={security.passkeys}
          totp={security.totp}
          passkey={passkey}
          onOpen={open}
          onEdit={(id) => open("passkey", id)}
          onBack={back}
        />
      ) : null}
      {message ? (
        <p role="status" className="mt-5 font-mono text-xs">
          {message}
        </p>
      ) : null}
      {actionDialog}
    </main>
  );
}
