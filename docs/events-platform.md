# Events platform

Status: current product and architecture overview

Milk & Henny operates public events, paid and complimentary tickets, attendee access, door and
checkpoint admission, communications, waitlists, and event-night games inside the
modular monolith.

Live scoring is quarantined. Historical ledgers and projections remain durable, and operational
team assignment can reuse participant records. Public points tools, leaderboards, and automatic
game-result consumption are retired. Scoring descriptions below concern retained historical
models and recovery rules, not available live features.

## Ownership

| Module                         | Responsibility                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------- |
| `features/events`              | Event records, publication, public detail, event drops, maps, and calendar output           |
| `features/tickets`             | Inventory, checkout, issuance, QR authority, redemption, refunds, and scanner rules         |
| `features/attendee-operations` | Attendee identity, capabilities, access links, handoff, and notifications                   |
| `features/event-operations`    | Neutral workflows that compose events, tickets, payments, and attendee operations           |
| `features/event-scoring`       | Retained historical ledgers and operational team/staff persistence; live scoring is retired |
| `features/communications`      | Staged communications, waitlists, and bounded durable email delivery                        |
| `features/game-results`        | Neutral official-result envelopes and durable outbox; score consumption is retired          |

Routes validate transport input, perform coarse authentication, call these workflows, and shape
responses. They do not decide ticket eligibility, refundability, capacity, scoring, or attendee
authority. Cross-feature logic belongs in `event-operations` or another neutral composition edge;
events and tickets do not import one another in both directions.

## Data ownership

Postgres is authoritative for events, ticket types, checkouts, tickets, redemptions, attendee and
staff identity, scoring, communications, waitlists, scheduler leases, and audit records. Capacity,
single admission, refunds, and durable outbox writes rely on transactions and constraints.

Postgres also owns production authentication/session state, rate limits, multiplayer rooms,
and official-result outboxes. Realtime wakes are advisory. R2 owns event and attendee media blobs;
neither wake publication nor an in-memory fiber substitutes for a durable record. Redis adapters
remain only for explicit non-production configurations.

## Runtime and scheduling

Events, tickets, attendee operations, event operations, staff access, scoring, communications, and
the application scheduler share the Events `ManagedRuntime`. Pure policy and repositories remain
ordinary TypeScript. The runtime owns cancellation, deadlines, typed workflow failures, bounded
delivery, scheduled fibers, advisory publication, telemetry, and resource finalization.

The scheduler starts only after Postgres migrations are ready. Durable Postgres leases prevent
overlap across replicas and deploys. It runs active communications, Pitch reminders, operations digests, and daily housekeeping and
recovery. Live scoring transitions and automatic score-result consumption are retired.

See [effect-lifecycle.md](./effect-lifecycle.md), [durable-work.md](./durable-work.md), and
[operations.md](./operations.md).

## Tickets and payments

- Ticket types and event capacity are enforced in the final database transaction.
- Paid issuance follows a signature-verified Stripe webhook, not the success redirect. Provider and
  domain idempotency prevent duplicate issuance.
- Complimentary tickets use the same issuance rules without a payment provider.
- Each admission entitlement has its own ticket authority. A successful online redemption is
  single-use under concurrency.
- Refunds return to the original payment method and invalidate only the affected entitlement unless
  an event-level cancellation workflow says otherwise.
- Transfers are assignment/handoff, not a resale marketplace. Product policy is recorded in
  [ticket-transfer-and-refund-policy.md](./ticket-transfer-and-refund-policy.md).
- A timeout or disconnect during a provider mutation has an uncertain outcome. Reconciliation reads
  Stripe and durable application state before deciding whether to retry.

Hosted Stripe Checkout keeps card data outside the application. Stripe remains the financial
receipt owner; Milk & Henny sends ticket and operational messages through its own outbox.

## Location, identity, and privacy

Public event pages expose only deliberately public location information. Exact venue data follows
the event's visibility policy and ticket-holder authority consistently across the page, calendar
files, maps, and messages.

Ticket ownership, attendee identity, and score identity are related but distinct. A ticket grants
admission authority; an event participant owns ledger entries; a verified person may link several
eligible records without moving immutable score history. Generated aliases are the public default,
and private names remain restricted to authorized operational surfaces.

Private ticket, attendee, staff, and score responses use `private, no-store`. Credentials, email
addresses, names, room IDs, and raw provider payloads are never telemetry labels.

## Waitlists and communications

Waitlists are verified, one-shot availability alerts, not reservations. A confirmed person may
wait for the event or a ticket type. Reconciliation selects eligible entries in FIFO order and caps
the batch to newly available capacity; one returned ticket must not notify the entire list.

The waitlist transition and email-outbox insert share a Postgres transaction. Stable idempotency
keys make staging safe to repeat. The communication worker owns bounded concurrent provider
delivery, deadlines, suppression, retries, feedback, and retention. Provider acceptance is not
inbox delivery.

A paid checkout converts the most recent compatible alert for the same event and normalized email.
Event-wide alerts match any ticket type; ticket-specific alerts match only that type. Converted
entries remain as history and link to the order, whose live ticket state remains authoritative.

## Scoring and event-night games

Games publish versioned, neutral official results. They do not import the scoring ledger or know
event point values. Event scoring owns eligibility, bindings, point conversion, claims, holds,
reversals, and participant/team attribution.

Score rules, balance calculations, rank rules, and eligibility stay pure. The Events runtime owns
transactional orchestration, result consumption, realtime score publication, retries for safe
operations, and telemetry. A game remains playable when event scoring is disabled.

Operational policy and closeout are in
[event-scoring/operations.md](./event-scoring/operations.md). The completed implementation checklist
in [event-scoring/README.md](https://github.com/machineyearningengineer/milkandhenny.com/blob/b283af0b19bd581f65cacd7bb52dff4982c90b57/docs/event-scoring/README.md) is historical evidence and not a substitute
for current verification.

## Door and event-night verification

Anyone can be put on the door by pointing their phone at the QR on the event's door page. That QR is a
scanner link: it needs no app or account, works on any number of phones, shows names but never emails
or payments, stops when the event ends, and can be turned off at once. "Door team" is the shared one;
adding a name makes another, so one person can be stopped without stopping the rest. People who need
to do more, or whose actions should carry their own name, are invited by email instead. That email's
link lasts 72 hours; the access it gives has no end unless one was chosen.

Guest album photos are sent and saved one at a time, so a dropped connection loses only the photo in
hand and sending it again is safe. Guests never receive the shared album's private delete link.
It holds 3,000 files, and Today says so once when it's 80% full.

The scanner is QR-first with manual search or entry as a recovery path. Offline admission may use a
signed, privacy-bounded manifest and queue, but the server redemption transaction remains the only
authoritative way to detect a duplicate across devices.

One scan lets in one person. The guest's name comes from the list already on the phone, so it shows before
the server answers; if the server takes over 3.5 seconds, the phone decides from that list and sends the
check-in later. Under the name is everyone who came with them, joined through the invitation's +1s, with
**let in too** for a +1 whose own phone is dead. Tickets bought in one order still ask who has arrived.
Several +1s also get **let them all in**. A +1's own ticket shows them, with
whoever invited them first underneath. The card stays on the first guest while their +1s come in. Tapping a
name in the search does exactly what scanning them does. **undo**, in the corner of the card, takes a check-in back for ten minutes.
A check-in with nobody left outside clears after 8 seconds. One with a +1 still to come, a repeat or a
refusal stays until the next scan. The guest list sits under the search
and is filtered by it. **+** in the search box adds a new name, or asks for it on a helper's link.

The first time a phone opens a scanner it practises: the same screens with made-up guests, one thing at a
time, and never talking to the server. **?** opens it again and **exit** leaves at any point. A change to what
the scanner shows belongs in `ScannerPractice.tsx` too.

A code counts once however long it is held up, and counts again after 1.5 seconds out of the picture. The
camera looks ten times a second, keeps the screen awake while it runs, rests after a minute without a
code or when the page is hidden, and comes back with one tap. A check-in and a refusal sound different.

Software tests cannot prove camera focus, battery life, venue Wi-Fi behavior, printer output, or a
human escalation runbook. Re-run the software and physical checks in
[event-night-readiness.md](./archive/event-night-readiness.md) for each material event; its recorded evidence
is a dated snapshot, not permanent readiness.
