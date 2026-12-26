import { defineConfig, devices } from "@playwright/test";
import { testDatabaseUrl } from "./__tests__/helpers/postgres-config";

const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:4173";
const webPort = new URL(baseURL).port || "4173";
const testDatabase = testDatabaseUrl();
// Fixture workers import app repositories as well as connecting directly.
process.env.TEST_DATABASE_URL = testDatabase;
process.env.DATABASE_URL = testDatabase;
const redisRestURL = process.env.PLAYWRIGHT_REDIS_REST_URL ?? "http://127.0.0.1:56380";
process.env.PLAYWRIGHT_REDIS_REST_URL = redisRestURL;
// Browser workers and the app server must select the same persistence fixtures.
// Keep these defaults local to Playwright so unit tests retain their own stores.
const fixtureStores = {
  ALBUM_STORE: process.env.ALBUM_STORE ?? "postgres",
  WORD_STORE: process.env.WORD_STORE ?? "postgres",
  BEST_DRESSED_STORE: process.env.BEST_DRESSED_STORE ?? "postgres",
  REPORT_STORE: process.env.REPORT_STORE ?? "postgres",
};
Object.assign(process.env, fixtureStores);

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  // Browser journeys share the isolated PostgreSQL test database and model a
  // single event night. Serial workers keep one journey from invalidating
  // another journey's attendee session or browser-history assumptions.
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "line",
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        // GitHub's machines already have Chrome, so there is nothing to download.
        channel: process.env.CI ? "chrome" : undefined,
      },
    },
  ],
  webServer: [
    {
      command: "node e2e/support/redis-rest-server.mjs",
      url: `${redisRestURL}/health`,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: "node scripts/test-s3-server.mjs",
      url: "http://127.0.0.1:4568/health",
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `pnpm dev:server --host 127.0.0.1 --port ${webPort} --strictPort`,
      url: `${baseURL}/things/pitches/new`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        ...process.env,
        ...fixtureStores,
        REDIS_REST_URL: redisRestURL,
        REDIS_REST_TOKEN: "local-browser-test",
        REDIS_URL: "redis://127.0.0.1:56379",
        // The content-admin browser fixture seeds an expiring attendee session in local Redis.
        ATTENDEE_SESSION_STORE: "redis",
        VITE_BASE_URL: baseURL,
        VITE_MEDIA_PUBLIC_URL: "http://127.0.0.1:4568/public",
        AUTH_SECRET: "playwright-auth-secret-at-least-thirty-two-characters",
        DATA_ENCRYPTION_KEY: "playwright-data-encryption-key-at-least-thirty-two-characters",
        ADMIN_PASSWORD: "playwright-admin-password",
        UPLOAD_PIN: "playwright-upload-pin",
        INVITATION_WHATSAPP_URL: "https://chat.whatsapp.com/PlaywrightGroup",
        INVITATION_HOST_WHATSAPP: "447700900123",
        R2_ACCOUNT_ID: "test",
        R2_PUBLIC_ACCESS_KEY: "test-public-access-key",
        R2_PUBLIC_SECRET_KEY: "test-public-secret-key",
        R2_PRIVATE_ACCESS_KEY: "test-private-access-key",
        R2_PRIVATE_SECRET_KEY: "test-private-secret-key",
        R2_PUBLIC_BUCKET: "public",
        R2_PRIVATE_BUCKET: "private",
        S3_ENDPOINT: "http://127.0.0.1:4568",
      },
    },
  ],
});
