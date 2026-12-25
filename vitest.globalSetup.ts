import { Client } from "pg";
import {
  assertTestDatabaseName,
  TEMPLATE_DATABASE,
  testDatabaseNamed,
  testDatabaseUrl,
} from "./__tests__/helpers/postgres-config";

/** Migrate once. Each database suite then copies the result. */
async function buildTemplate(client: Client): Promise<void> {
  await client.query(`drop database if exists ${TEMPLATE_DATABASE} with (force)`);
  await client.query(`create database ${TEMPLATE_DATABASE}`);
  const before = process.env.DATABASE_URL;
  process.env.DATABASE_URL = testDatabaseNamed(TEMPLATE_DATABASE);
  const { runMigrations } = await import("./lib/platform/migrations.server");
  const { closePool } = await import("./lib/platform/postgres.server");
  try {
    await runMigrations();
  } finally {
    // A database with anyone connected can't be copied.
    await closePool();
    if (before === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = before;
  }
}

/**
 * Probe for a test Postgres once, before any suite runs.
 *
 * Database-backed suites skip rather than fail when none is reachable, so a
 * clone without Docker still gets a green run for everything else. CI is
 * expected to provide one.
 */
export default async function globalSetup() {
  const connectionString = testDatabaseUrl();

  let reachable = false;
  const client = new Client({ connectionString, connectionTimeoutMillis: 2_000 });
  try {
    await client.connect();
    const { rows } = await client.query<{ database: string }>(
      "select current_database() as database",
    );
    assertTestDatabaseName(rows[0].database);
    reachable = true;
    await buildTemplate(client);
    process.env.MAH_TEST_DB_READY = "1";
    process.env.TEST_DATABASE_URL = connectionString;
  } catch (cause) {
    // A migration that fails is a failure, never a reason to skip.
    if (reachable) throw cause;
    process.env.MAH_TEST_DB_READY = "0";
    if (process.env.CI) {
      throw new Error(
        "CI requires a reachable TEST_DATABASE_URL; database verification cannot be skipped.",
        { cause },
      );
    }
    console.warn(
      "\n[tests] No Postgres at",
      connectionString.replace(/:[^:@]*@/, ":***@"),
      "— database-backed suites will be skipped.\n",
    );
  } finally {
    await client.end().catch(() => {});
  }
}
