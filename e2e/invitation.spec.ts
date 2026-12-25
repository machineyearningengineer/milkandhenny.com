import { expect, test } from "@playwright/test";
import { Pool } from "pg";

const SLUG = "shiny-shokoto";
const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });

async function clear() {
  await pool.query("delete from invitation_replies where event_slug = $1", [SLUG]);
  await pool.query("delete from invitations where event_slug = $1", [SLUG]);
  await pool.query("delete from event_participants where event_slug = $1", [SLUG]);
  await pool.query("delete from tickets where event_slug = $1", [SLUG]);
  await pool.query("delete from events where slug = $1", [SLUG]);
}

test.beforeAll(async () => {
  await clear();
  await pool.query(
    `insert into events (slug, title, status, starts_at, area)
     values ($1, 'Shiny Shokoto', 'published', now() + interval '1 day', 'London')`,
    [SLUG],
  );
  await pool.query(
    `insert into ticket_types (event_slug, id, name, price_minor, quantity, per_person_limit)
     values ($1, 'guest', 'Guest', 0, 50, 1)`,
    [SLUG],
  );
});

test.afterAll(async () => {
  await clear();
  await pool.end();
});

for (const design of ["letter", "film", "player", "ring", "cloth"]) {
  test(`the ${design} invitation opens without a fault`, async ({ page }) => {
    const faults: string[] = [];
    page.on("pageerror", (error) => faults.push(error.message));
    page.on("response", (response) => {
      if (response.status() >= 400) faults.push(`${response.status()} ${response.url()}`);
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/shiny-shokoto?design=${design}`);
    await expect(page.getByRole("button", { name: /site/i })).toBeVisible();
    await page.waitForTimeout(500);
    expect(faults).toEqual([]);
  });
}

test("a guest answers, signs and comes back", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  // The film's flat version: the same journey without waiting on a graphics card.
  await page.goto("/shiny-shokoto?design=film&nogl");
  await page.getByRole("button", { name: "Tap to go in" }).click();
  await page.getByRole("button", { name: "Skip" }).click();
  await page.getByRole("button", { name: "INVOLVE ME" }).click();
  await page.getByLabel("Full name").fill("Ada Lovelace");
  await page.getByLabel("Email", { exact: true }).fill("ada.invitation@example.com");
  await page.getByLabel(/wear something shiny/i).check();
  await page.getByRole("button", { name: "NOW SIGN IT" }).click();
  await page.getByRole("button", { name: "Type it" }).click();
  await page.locator("#ty").fill("Ada");
  const answered = page.waitForResponse("**/api/invitation/reply");
  await page.getByRole("button", { name: "THAT'S ME" }).click();
  const { ticket } = (await (await answered).json()) as { ticket: string };
  await expect(page.getByRole("heading", { name: "You're in, Ada." })).toBeVisible();

  await page.goto(`/shiny-shokoto?ticket=${ticket}`);
  await expect(page.getByRole("heading", { name: "You're in, Ada." })).toBeVisible();
});

test("the homepage switch, the way past it, and the wall", async ({ page, context }) => {
  await pool.query(
    `insert into invitations (event_slug, takeover, wall_token)
     values ($1, true, 'wal_abcdefghijklmnopqrstuvwxyz0')
     on conflict (event_slug) do update
       set takeover = true, wall_token = excluded.wall_token`,
    [SLUG],
  );
  await expect(async () => {
    await page.goto("/");
    await expect(page.locator("#invitation")).toBeAttached({ timeout: 500 });
  }).toPass({ timeout: 20_000 });

  await context.addCookies([{ name: "mh-site", value: "1", url: new URL(page.url()).origin }]);
  await page.goto("/");
  await expect(page.getByText("thoughts, stories, and things worth sharing")).toBeVisible();

  await page.goto("/wall/wal_abcdefghijklmnopqrstuvwxyz0");
  await expect(page.getByText(/signed/).first()).toBeVisible();
  await pool.query("update invitations set takeover = false where event_slug = $1", [SLUG]);
});
