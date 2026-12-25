# Postgres migration and runtime roles

Use separate migration and runtime credentials. The last production role observation recorded
in this runbook was on 2026-09-26; it does not establish today's principal or grants. Verify the
current role before credential changes. The historical cutover evidence is in
[the archive](https://github.com/machineyearningengineer/milkandhenny.com/blob/b283af0b19bd581f65cacd7bb52dff4982c90b57/docs/archive/postgres-cutover-plan.md).

The application now supports two schema startup modes:

| `DATABASE_SCHEMA_MODE` | Startup behavior                                                                          | Credential                                 |
| ---------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------ |
| `migrate` (default)    | Apply ordered migrations under an advisory lock, then start scheduled work                | Existing privileged development credential |
| `verify`               | Read and verify every migration checksum and required pitch-document schema; issue no DDL | Non-superuser runtime credential           |

In production the Railway service `migrate` applies them. It redeploys only when
`lib/platform/migration*` changes, runs `node .output/migrate/index.mjs` and exits. `web` and
`media-worker` start at the same time and wait for it, for up to the five-minute health-check
timeout, while the previous version keeps serving. If a migration fails, its transaction rolls
back, the new version never becomes healthy and the previous one stays up: read the `migrate` logs.
The previous version serves against the new schema for a minute or two, so a migration must not
remove or rename anything it still uses. A build older than the newest applied migration will not
start, so roll forward rather than back. To apply them by hand, run
`DATABASE_URL=<administrator URL> pnpm database:migrate`. It is safe to rerun. For preflight, run
`DATABASE_URL=<runtime URL> pnpm database:verify` using the exact web/worker credential.
Do not put a privileged migration URL in web or worker environments. Only `migrate` has it, as a
reference to the `Postgres` service, so nobody copies the password.

Install [the runtime-role grants](../ops/postgres-runtime-role.sql) as the owner of public
migrations. It creates a no-login `mah_app_runtime` role, grants DML on existing public tables,
usage on their sequences, and default grants for future tables created by the same migration
owner. The role has no schema CREATE permission. Enable LOGIN and set its password
interactively in `psql`; store its URL as the runtime `DATABASE_URL`. Keep the administrator URL
only in the deploy/migration secret scope. Re-run the grant script after a migration-owner
change and before switching a runtime to a newly created table.

Before production credential change, prove all of the following with the runtime connection:

- `current_user = 'mah_app_runtime'` and its `rolsuper`, `rolcreaterole` and `rolcreatedb` flags
  are false.
- `has_schema_privilege(current_user, 'public', 'CREATE')` and
  `has_schema_privilege(current_user, 'legacy_archive', 'USAGE')` are false.
- `has_table_privilege(current_user, 'diagnostic_legacy_reports', 'SELECT')` is false
  after migration `0104`; current diagnostic reports remain readable.
- `has_table_privilege(current_user, 'best_dressed_legacy_votes', 'SELECT')` is false
  after migration `0105`; active voting tables remain accessible.
- `pnpm database:verify` succeeds, representative web/worker reads and writes succeed, and
  the [guest archive importer](./legacy-guest-archive.md) remains the only archive login.

The live production web role was observed as `postgres` with `rolsuper=true` on 2026-09-26.
Until that credential is replaced and production access checks pass, the restricted archive
must not be installed or imported there.
