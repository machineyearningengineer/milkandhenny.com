# Operations

## Database schema access

The default web boot applies database migrations. A restricted runtime can set
`DATABASE_SCHEMA_MODE=verify`: it then waits for the `migrate` service to apply them.
Use `pnpm database:verify` with the runtime credential before switching production.
The role grants and production gates are in [the Postgres runtime-role runbook](./postgres-runtime-roles.md).

## Daily maintenance

The web process runs daily housekeeping through the Events runtime and the
`daily-maintenance` Postgres job lease. Every replica may attempt recovery, but only one lease
holder runs the batch. It starts after database migrations, checks for due work every minute,
and runs every 24 hours after a successful pass. A failed pass retries after one hour. Each task
has a 10-minute deadline; failure is logged and later tasks still run. The batch has a three-hour
deadline and records failure if any task failed. `APP_SCHEDULER_DISABLED=true` is an emergency
stop for all web-owned schedules, not the normal deployment mode.

The daily batch cleans transfers, Pitches, communication links, email retention, attendee
access, attendee sessions, passkey ceremonies, rate limits, reports, Best Dressed, auth state,
word shares, orphaned word media, and transfer-media reconciliation. Email delivery, event drops,
Pitch reminders, operations digests, and game-pool cleanup have their own shorter Postgres-leased
web schedules. Authenticated `/api/cron/*` routes remain available for manual recovery with
`CRON_SECRET`.

Inspect `application_scheduled_jobs` or the admin scheduler snapshot for `daily-maintenance`.
`last_succeeded_at` confirms a complete pass; `last_failed_at` and `last_error` identify a
failed batch. Per-task `scheduler.maintenance` log events show which task failed. Alert when a
complete pass has not succeeded for 36 hours.
The rate-limit cleanup removes at most 10,000 expired rows per daily run. Check its reported
`removed` count and raise the schedule or batch budget if it repeatedly reaches that ceiling.
When `AUTH_TOKEN_STORE=postgres`, the daily batch also removes up to 10,000 expired login dedupe and
revocation rows and token-session records older than 60 days past expiry. Check the reported
counts if any category reaches that bound repeatedly.
When `AUTH_CLI_STORE=postgres`, the same auth cleanup call also removes up to 10,000 expired CLI
request and one-time code rows. Monitor both counts for repeated batch saturation.
With `ATTENDEE_SESSION_STORE=postgres`, the daily batch also removes up to 10,000 expired attendee
session rows per daily pass. The person-version rows remain until a separate account-retention
decision because they preserve person-wide revocation semantics.
When `PASSKEY_CEREMONY_STORE=postgres`, the same attendee cleanup call also removes up to 10,000
expired passkey ceremonies and reports `ceremoniesRemoved`.
With `REPORT_STORE=postgres`, daily maintenance also removes up to 1,000 expired
current report rows, report receipts and report rate windows per category. With
`BEST_DRESSED_STORE=postgres`, it removes up to 1,000 expired voter receipts,
vote tokens and codes per category. Read and vote paths enforce expiry even if a
cleanup pass is delayed. Check for repeated batch saturation.

## Capability checks

```bash
curl -fsS https://milkandhenny.com/api/health
```

Use `/health` for the safe human view. Use the admin-protected `/api/debug` only when diagnosing
dependencies; it performs deeper database, object-storage, and runtime checks.

## Backups and restore

Follow [disaster-recovery.md](./disaster-recovery.md) for the current backup decision and restore
drill. Private transfers expire; permanent media and database records have different recovery
requirements.

### Staged object audits

Before selecting the Postgres transfer catalogue in production, run
`pnpm transfers:audit-sources` from a checkout with `DATABASE_URL` and private R2 read credentials.
It reads up to 1,000 active transfer file rows and checks their retained source objects. The
command exits nonzero on a missing object, a recorded size mismatch, an unverified size, an R2
error, or an incomplete scan. It makes no database or object-storage changes. A larger active
catalogue requires an explicitly raised bound in the audit code and a measured run; a partial
scan is not cutover evidence.

Before selecting the Postgres album repository, run `pnpm albums:audit-objects` from a checkout
with `DATABASE_URL` and private and public R2 read credentials. It checks up to 250 imported
photos: private originals and derivatives for every photo, plus public derivatives for published
albums. It exits nonzero on missing objects, original-size discrepancies, R2 errors or a partial
scan. It makes no changes. The same maintenance freeze and complete-scan requirement apply.

In production Postgres transfer mode, admin and CLI hard reset tombstone up to 1,000 current transfers
in bounded batches and queue deletion of their known private objects. The media worker finishes
those deletions; the command does not prove R2 is empty. Run deep cleanup after its late-upload
grace period to stage old unreferenced objects. Stop transfer writers before a full reset so a
new transfer cannot appear between batches.

## Email delivery events

Follow [cloudflare-email-events.md](./cloudflare-email-events.md). Cloudflare Queue events are the authoritative path for bounce and complaint suppression. The initial REST response proves only that Cloudflare accepted the message.

The admin **communications → delivery** view and `pnpm cli email …` expose the same authenticated
ledger and controls. “Provider accepted” never means “delivered”: inbox delivery is shown only after
a provider event. The admin warns when accepted messages have no provider event after 15 minutes.

Email is deliberately transient:

- the outbox's message body and recipient-address copy are removed immediately after provider
  acceptance or a terminal failure;
- retryable content is removed after 7 days or 10 attempts;
- normalized provider delivery events are kept for 30 days;
- masked operational ledger metadata is kept for 120 days;
- bounce and complaint suppressions keep only a recipient hash and masked hint until an operator
  reviews them, because forgetting them would cause repeat delivery to a bad or objecting address.

A bounce opens one warning per address. It closes when an email reaches that address, or when a
corrected address receives the email that replaced it. The bad address stays blocked in the second case.
Any feature that lets someone correct their address gets this by passing the old one as
`replacesRecipient: hashEmailRecipient(oldAddress)` in the email's `context`. For a fake address, use
**keep blocked + close warning** or `pnpm cli email keep-blocked <recipient-hash>`.

Payment, refund, ticket and consent records have their own retention rules and are not deleted by
email cleanup. Run `pnpm cli email status` to inspect the policy, `pnpm cli email drain` to process
the queue, and `pnpm cli email cleanup --step-up` to apply retention immediately.

## Runtime limits

- Start the web process at 512 MB–1 GB RAM and 0.5–1 vCPU.
- Keep one replica until observed traffic requires more.
- Before adding a second web replica, confirm the Postgres realtime backplane is selected and
  healthy so cross-replica wake delivery works.
- Do not attach a volume; application durability belongs in Postgres or object storage.
- Keep `MEDIA_PROCESSOR_MODE=local` while no media worker is running; a queue with no consumer only accumulates.
- Set host-level memory and spending limits, but leave enough headroom for image transformations.
- Set `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=30` so Nitro can close sockets and dispose subsystem
  Effect runtimes after `SIGTERM`.

`RAILWAY_DEPLOYMENT_DRAINING_SECONDS` is Railway lifecycle configuration, not part of the application environment contract. Application runtime metadata uses `APP_COMMIT_SHA` and `APP_INSTANCE_ID`; Railway-provided metadata is an optional deployment adapter.

## Multiplayer scaling

Each replica owns one managed Multiplayer runtime, one bounded local socket registry, and a
Postgres realtime listener. Authoritative rooms are stored in Postgres; notifications only wake
other replicas to read committed state.

The admin system-health panel reports the current replica and backplane. Confirm it reports
`postgres` and remains healthy before scaling beyond one web replica.

Socket input is bounded by message size, message rate, wake frequency, per-room connections, and per-process connections. Rejected overloads use a retryable WebSocket close code. Durable HTTP reconciliation remains authoritative when a wake is delayed or lost.

## Deploy

1. Build and deploy the Dockerfile.
2. Wait for a successful terminal deployment state.
3. Verify `/api/health` and inspect bounded startup logs.
4. Exercise images, authentication, admin reads, uploads, and a disposable transfer.
5. Keep the prior deployment available until the observation window ends.

## Incident order

1. Check platform deployment state and restarts.
2. Check `/api/health`.
3. Inspect recent structured error logs by request ID/scope.
4. Use `/api/debug` to distinguish database, object-storage, lock contention, and realtime fan-out failure.
5. Roll back DNS or the deployment if a required flow is broken. First check that the rollback does
   not [cross a migration](./deployment.md#safe-railway-release). If it does, fix forward: the older web
   service fails its health check, but an older media worker passes its own and keeps processing jobs.
6. Rotate credentials only if exposure is suspected; rotation makes rollback harder.

## Media worker

Bring the worker up before switching the web service to `hybrid` — the reverse order queues jobs nobody drains. Full cutover and rollback order is in [media-worker.md](./media-worker.md#cutover).

The worker claims leased Postgres media jobs. It writes a heartbeat every five minutes and runs
a sweep every 15 minutes that requeues failed or stranded files. It cancels
obsolete jobs and clears abandoned outputs only when `MEDIA_RECONCILE_INTERVAL_MS` is set above
`0`. The daily maintenance run repeats the requeue as a backstop.
