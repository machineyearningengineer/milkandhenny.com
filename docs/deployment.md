# Deployment

## Portable artifact

The root `Dockerfile` is the production contract. It builds TanStack Start with Nitro's Node preset
and copies `.output` and operational scripts into an unprivileged runtime image.

Public browser configuration is supplied as Docker build arguments:

```text
VITE_BASE_URL
VITE_MEDIA_PUBLIC_URL
VITE_TRANSFER_MEDIA_BROWSER_PREP
VITE_MULTI_FILE_ZIP_URL
VITE_MULTI_FILE_ZIP_MODE
```

All credentials remain runtime variables.

Use two R2 buckets:

- `R2_PUBLIC_BUCKET=milkandhenny-pics`, connected to `pics.milkandhenny.com`;
- `R2_PRIVATE_BUCKET=milkandhenny-private`, with both custom-domain and `r2.dev` public access disabled.
- independent Object Read & Write credentials scoped to each bucket: `R2_PUBLIC_ACCESS_KEY` / `R2_PUBLIC_SECRET_KEY` and `R2_PRIVATE_ACCESS_KEY` / `R2_PRIVATE_SECRET_KEY`;
- the versioned CORS and lifecycle policies in [`ops/r2`](../ops/r2/).

Disable the private bucket's `r2.dev` URL as well as custom domains. Enable caching only on the public bucket's custom domain. A published file can be downloaded or cached by a visitor, so unpublishing stops future discovery and origin reads but cannot recall copies that already left the service.

Use separate R2 API tokens scoped to the public and private buckets. Never connect the private bucket to a public hostname.

Apply the checked-in policies with the [`cf` CLI](https://developers.cloudflare.com/cf/), after
`cf auth login` and checking the account with `cf auth whoami`. Add `--dry-run` first to validate
the request without applying it:

```bash
cf r2 buckets cors update milkandhenny-pics --body @ops/r2/cors-public.json --force
cf r2 buckets cors update milkandhenny-private --body @ops/r2/cors-private.json --force
cf r2 buckets lifecycle update milkandhenny-pics --body @ops/r2/lifecycle-public.json --force
cf r2 buckets lifecycle update milkandhenny-private --body @ops/r2/lifecycle-private.json --force
```

The public policy is browser read-only and supports published media plus ranged reads. Every browser upload stages in the private bucket, whose policy supports presigned PUTs, ranged reads, and authorised downloads. The private bucket expires abandoned word and album staging objects after one day. Transfer expiry also belongs there because transfer objects are never published. When adding another browser origin or signed request header, update the relevant policy and apply it explicitly.

The checked-in CORS policies are production policies and intentionally contain only the canonical apex and redirecting `www` origin. Do not add preview hosts or localhost origins to the production buckets. Use separate development buckets and policies when local browser-to-storage access is required.

## Railway

Railway's service settings are declared in [`.railway/railway.ts`](../.railway/railway.ts)
(Railway Infrastructure as Code): `web` and `media-worker` build the Dockerfile, check
`/api/health` with a five-minute timeout, restart on failure up to three times, and run one replica in
`europe-west4`. `postgres-backup` and `migrate`, which [updates the database](./postgres-runtime-roles.md)
when a change needs it, are declared there too. The Postgres database, its volume, and all
variables are deliberately not in the file, so applying it never touches them. Start with one
replica, 512 MB–1 GB memory, 0.5–1 vCPU, and no persistent volume.

Railway does not read `.railway/railway.ts` on deploy; the settings live on the services. To change
one, edit the file, then from the repository root:

```bash
npm ci --prefix .railway   # installs the IaC SDK; it is not an app dependency
railway config plan        # must list only the change you intend
railway config apply
```

A change to build or deploy settings redeploys the affected services. Check the plan for anything
you did not mean to change before applying, and run `railway config plan` after any dashboard edit
to keep the file and Railway in step.

The canonical production origin is `https://milkandhenny.com`. Cloudflare redirects
`www` to the apex host while preserving the path and query string.

The web service owns product-time jobs and daily housekeeping through durable
Postgres leases. No separate maintenance service is required. The one cron service,
`postgres-backup`, only dumps the database to R2; see [database backups](./backups.md).

### Safe Railway release

Merging to `main` deploys `web` and `media-worker` by itself, and Railway does not wait for CI, so
merge only once CI has passed. Wait for the merged commit to be live:

```bash
(
  git fetch origin main || exit 1
  sha=$(git rev-parse origin/main) || exit 1
  for _ in $(seq 40); do
    live=$(curl -fsS --max-time 10 https://milkandhenny.com/api/health | jq -r .commit)
    [ "$live" = "$sha" ] && echo "live: $sha" && exit 0
    sleep 15
  done
  echo "not live yet, last answer: $live"
  exit 1
)
```

Compare `commit`, not `version`, which can be a fixed label. If the loop gives up, look at
`railway deployment list --service web`. The commit never matches when the change touched no watched
path, or when a later merge replaced it. The health endpoint covers `web` only; check the worker with
`railway deployment list --service media-worker`.

To release a commit without merging, verify it first. If CI passed on exactly this commit, run
only `pnpm test:coverage`: every Vitest test, plus the coverage thresholds CI does not enforce.
Without a CI pass, run the whole gate:

```bash
pnpm verify:release
```

Then upload it and wait for that deployment. `railway up` sends the folder as it is, uncommitted
edits included, so this stops unless the tree is clean. It also names the project and environment,
because in a folder that is not linked `railway up` can create a new project. An uploaded tree has no
commit to compare, so the loop follows the deployment ID:

```bash
(
  service=web
  [ -z "$(git status --porcelain)" ] || { echo "uncommitted changes, not uploading"; exit 1; }
  project=$(railway list --json | jq -er '.[] | select(.name == "milkandhenny").id') || { echo "project not found"; exit 1; }
  target=(--project "$project" --environment production --service "$service")
  id=$(railway up "${target[@]}" --detach --json -m "release: describe the change" | tail -n 1 | jq -er .deploymentId) || { echo "upload failed"; exit 1; }
  for _ in $(seq 60); do
    state=$(railway deployment list "${target[@]}" --json | jq -r --arg id "$id" '.[] | select(.id == $id).status')
    case "$state" in SUCCESS | FAILED | CRASHED | REMOVED | SKIPPED) break ;; esac
    sleep 15
  done
  echo "$service $id: $state"
  [ "$state" = SUCCESS ]
)
```

This updates only `web`. When the change affects media processing, run it again with
`service=media-worker`.
It does not update the database either. `web` will not become healthy until any new migration has been
applied, so see [how that is done](./postgres-runtime-roles.md) first.

Both blocks exit non-zero on failure or timeout. Only `SUCCESS` is a completed release. Then check the health endpoint and canonical origin:

```bash
curl --fail https://milkandhenny.com/api/health
curl --fail -I https://milkandhenny.com/
```

Railway watches the application and runtime inputs listed in `.railway/railway.ts`. Changes only
to tests, browser configuration, CI, or documentation do not trigger a web
service deployment. The previous successful deployment remains available for
rollback; do not delete it as part of a normal release.

**A rollback cannot cross a migration.** On boot, a web release refuses a database that holds a
migration it does not know. The web service's `/api/health` then returns 503 and scheduled jobs (event
email, reminders, cleanup) stay off, so on Railway the older deployment fails its health check.

The media worker has no such guard. Rolled back past a migration, it logs the failed migration check
but still passes its health check and keeps processing jobs, with old code on the newer database.
Nothing stops it for you, so do not roll it back past a migration either.

Before rolling back either service, check whether any release since the target changed
`lib/platform/migrations.server.ts`:

```bash
git diff --stat <target-commit> <live-commit> -- lib/platform/migrations.server.ts
```

If it did, fix forward: revert the faulty code, keep the migration, and release that. Do not edit
`schema_migrations` by hand to get an older release to start.

## Credentials

Every secret the production web service, media worker and email-event relay Worker read is listed
here. Values live in Bitwarden, in the project's production collection, and in the runtime
that reads them; this table records names only. Each credential has one name, used for the
provider credential and its Bitwarden item, following
`<project>-<env>-<holder>-<purpose>-<access>`. A credential maps to one variable, or to the key pair
its provider issues together.

| Credential and Bitwarden item                     | Variable                                          | Stored in                                                                         | Scope                                                                                                           |
| ------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `milkandhenny-prod-railway-email-send`            | `EMAIL_API_KEY`                                   | Railway `web`                                                                     | Cloudflare API token, Email Sending send permission, one account                                                |
| `milkandhenny-prod-railway-r2-public-write`       | `R2_PUBLIC_ACCESS_KEY` / `R2_PUBLIC_SECRET_KEY`   | Railway `web` and `media-worker`                                                  | Cloudflare R2 token, Object Read & Write, bucket `milkandhenny-pics` only                                       |
| `milkandhenny-prod-railway-r2-private-write`      | `R2_PRIVATE_ACCESS_KEY` / `R2_PRIVATE_SECRET_KEY` | Railway `web` and `media-worker`                                                  | Cloudflare R2 token, Object Read & Write, bucket `milkandhenny-private` only                                    |
| `milkandhenny-prod-railway-database-write`        | `DATABASE_URL`                                    | Railway `web`                                                                     | One database; target is the [`mah_app_runtime` role](./postgres-runtime-roles.md), currently the owner          |
| `milkandhenny-prod-railway-media-database-write`  | `DATABASE_URL`                                    | Railway `media-worker`                                                            | One database; a login granted only the [`mah_media_worker` role](./media-worker.md#postgres-worker-credentials) |
| `milkandhenny-prod-railway-stripe-checkout-write` | `STRIPE_SECRET_KEY`                               | Railway `web`, only while selling paid tickets                                    | Stripe restricted key: write Checkout Sessions and Refunds, read PaymentIntents and Refunds                     |
| `milkandhenny-prod-railway-stripe-webhook-write`  | `STRIPE_WEBHOOK_SECRET`                           | Railway `web`, only while selling paid tickets                                    | Signing secret of the one `/api/stripe/webhook` endpoint                                                        |
| `milkandhenny-prod-worker-email-events-write`     | `EMAIL_EVENT_SECRET`                              | Railway `web` and Cloudflare Worker `milkandhenny-email-event-relay` secret       | Generated; authenticates the relay to `/api/email/events/cloudflare` only                                       |
| `milkandhenny-prod-railway-auth-signing-admin`    | `AUTH_SECRET`                                     | Railway `web`                                                                     | Generated; signs every session and derives token-encryption keys                                                |
| `milkandhenny-prod-railway-admin-login-admin`     | `ADMIN_PASSWORD`                                  | Railway `web`                                                                     | Generated; admin sign-in                                                                                        |
| `milkandhenny-prod-railway-upload-pin-write`      | `UPLOAD_PIN`                                      | Railway `web`                                                                     | Generated; guest upload gate                                                                                    |
| `milkandhenny-prod-railway-cron-write`            | `CRON_SECRET`                                     | Railway `web`                                                                     | Generated; manual maintenance routes only                                                                       |
| `milkandhenny-prod-railway-backup-drop-write`     | `BACKUP_DROP_TOKEN`                               | Railway `postgres-backup` and Cloudflare Worker `milkandhenny-backup-drop` secret | Generated; creates new objects in R2 `milkandhenny-backups` only, see [backups](./backups.md)                   |

`EMAIL_EVENT_SECRET` is one value held by two runtimes. It is named for the relay Worker, which
presents it; the web service only verifies it. Rotate it in both places together, following
[cloudflare-email-events.md](./cloudflare-email-events.md).

Production has no Redis connection variables. Once the web service uses its runtime role,
the Postgres owner URL stays only in the Railway `Postgres` service, which `migrate` reads by reference. Operator-run commands such as
the [guest archive importer](./legacy-guest-archive.md) and `pnpm event-scoring` receive their
values for that one command and are not runtime credentials.

When a provider credential or Bitwarden item does not match this table, rename it and this table
together. Rotation replaces the value and keeps the name.

Cloudflare records no last-used date for Email Sending or for R2's S3 endpoint, so an empty date on
those tokens is not evidence that they are unused; confirm with application logs before revoking.
The older combined account token `prod-milkandhenny-r2-rw` predates the per-bucket tokens and is
not referenced by this table.

## VPS

Use Docker with a reverse proxy such as Caddy or nginx. Terminate TLS at the proxy, forward the original host/protocol headers, and keep the Node process private.

```yaml
services:
  web:
    image: milkandhenny:latest
    restart: unless-stopped
    env_file: .env.production
    ports:
      - "127.0.0.1:3000:3000"
```

The web process runs the Postgres-leased daily maintenance job after database migrations.

## Cutover and rollback

1. Deploy on a temporary hostname.
2. Verify `/api/health`, `/health`, authentication, images, uploads, transfers, and admin reads.
3. Add both apex and `www` custom domains to the new host.
4. Apply the exact DNS verification and routing records returned by the host.
5. Verify TLS and canonical redirects.
6. Keep the previous deployment untouched during the observation window.
7. Roll back by restoring the old DNS records if a critical flow fails. If both hosts use the
   same database, first check that the old release knows
   [every applied migration](#safe-railway-release).

Do not delete the previous project or rotate shared credentials until the new deployment is stable.
