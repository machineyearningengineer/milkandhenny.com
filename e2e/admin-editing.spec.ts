import { test, expect, type Page } from "@playwright/test";
import sharp from "sharp";
import jsQR from "jsqr";
import { Pool } from "pg";
import { waitForAppHydration } from "./support/hydration";

async function unlock(page: Page) {
  await page.goto("/admin?view=events");
  await waitForAppHydration(page);
  if (await page.getByLabel("admin password", { exact: true }).isVisible()) {
    await page.getByLabel("admin password", { exact: true }).fill("playwright-admin-password");
    await page.getByRole("button", { name: "unlock", exact: true }).click();
    await waitForAppHydration(page);
    await page.goto("/admin?view=events");
    await waitForAppHydration(page);
  }
}

test("survey choices can be typed one per line", async ({ page }) => {
  test.setTimeout(120_000);
  const database = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const slug = `survey-choices-${Date.now()}`;
  try {
    await unlock(page);
    await page.goto("/admin?view=communications&communicationTab=feedback");
    await waitForAppHydration(page);
    await page.getByRole("button", { name: "new survey", exact: true }).click();
    await page.getByLabel("title", { exact: true }).fill("Survey choices QA");
    await page.getByLabel("slug", { exact: true }).fill(slug);
    await page.getByLabel("prompt", { exact: true }).fill("Which room?");
    await page.getByRole("button", { name: "answer shape", exact: true }).click();
    await page.getByRole("option", { name: "one choice", exact: true }).click();
    const choices = page.getByLabel("choices", { exact: true });
    await choices.click();
    await page.keyboard.type("Main room");
    await page.keyboard.press("Enter");
    await page.keyboard.type("The garden ");
    await page.keyboard.press("Enter");
    await expect(choices).toHaveValue("Main room\nThe garden \n");
    await page.getByRole("button", { name: "save survey", exact: true }).click();
    await expect(page.getByText("edit survey", { exact: true })).toBeVisible();
    expect(
      (
        await database.query(
          "select questions->0->'options' as options from surveys where slug=$1",
          [slug],
        )
      ).rows,
    ).toEqual([{ options: ["Main room", "The garden"] }]);
  } finally {
    await database.query("delete from surveys where slug=$1", [slug]);
    await database.end();
  }
});

test("a survey question added after removing one keeps its own answers", async ({ page }) => {
  test.setTimeout(120_000);
  const database = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const slug = `survey-questions-${Date.now()}`;
  try {
    await unlock(page);
    await page.goto("/admin?view=communications&communicationTab=feedback");
    await waitForAppHydration(page);
    await page.getByRole("button", { name: "new survey", exact: true }).click();
    await page.getByLabel("title", { exact: true }).fill("Survey questions QA");
    await page.getByLabel("slug", { exact: true }).fill(slug);
    const prompts = page.getByLabel("prompt", { exact: true });
    const add = page.getByRole("button", { name: "add question", exact: true });
    await prompts.fill("First");
    await add.click();
    await prompts.nth(1).fill("Second");
    await add.click();
    await prompts.nth(2).fill("Third");
    await page.getByRole("button", { name: "remove", exact: true }).nth(1).click();
    await add.click();
    await prompts.nth(2).fill("Fourth");
    await page.getByRole("button", { name: "save survey", exact: true }).click();
    await expect(page.getByText("edit survey", { exact: true })).toBeVisible();
    const { questions } = (
      await database.query("select questions from surveys where slug=$1", [slug])
    ).rows[0] as { questions: Array<{ id: string; label: string }> };
    expect(questions.map((question) => question.label)).toEqual(["First", "Third", "Fourth"]);
    expect(new Set(questions.map((question) => question.id)).size).toBe(3);
  } finally {
    await database.query("delete from surveys where slug=$1", [slug]);
    await database.end();
  }
});

test("an attendee email must be previewed again after it changes", async ({ page }) => {
  test.setTimeout(120_000);
  const database = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const slug = `email-preview-${Date.now()}`;
  try {
    await database.query(
      "insert into events(slug,title,status,starts_at,timezone) values ($1,'Email preview QA','published',now() + interval '2 days','Europe/London')",
      [slug],
    );
    await database.query(
      "insert into ticket_types(event_slug,id,name,quantity) values ($1,'general','General',10)",
      [slug],
    );
    await database.query(
      `insert into tickets(id,event_slug,ticket_type_id,holder_name,email,order_id)
       values ($2,$1,'general','Preview Guest','preview-guest@example.com',$3)`,
      [slug, `TICKET-${slug}`, `order-${slug}`],
    );
    await unlock(page);
    await page.goto(`/admin?view=events&eventWorkspace=events&event=${slug}`);
    await waitForAppHydration(page);
    await page
      .getByRole("navigation", { name: "Email preview QA tools" })
      .getByRole("button", { name: "messages", exact: true })
      .click();
    const subject = page.getByLabel("subject", { exact: true });
    const message = page.getByRole("textbox", { name: /^message/ });
    const preview = page.getByRole("button", { name: "preview", exact: true });
    const send = page.getByRole("button", { name: "send", exact: true });
    const frame = page.getByTitle("Email preview");
    await subject.fill("Doors");
    await message.fill("Doors open at eight.");
    await expect(send).toBeDisabled();
    await preview.click();
    await expect(send).toBeEnabled();
    await expect(
      frame.contentFrame().getByText("Doors open at eight.").filter({ visible: true }),
    ).toBeVisible();

    await message.fill("Doors open at nine.");
    await expect(send).toBeDisabled();
    await expect(frame).toHaveCount(0);
    await preview.click();
    await expect(send).toBeEnabled();

    // A narrower audience needs its own preview too.
    await page.getByRole("button", { name: /^pick people/ }).click();
    await page.getByRole("checkbox", { name: /Preview Guest/ }).check();
    await expect(send).toBeDisabled();

    // Editing while a preview loads must not approve the newer text.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**/api/admin/events/${slug}/email`, async (route) => {
      await gate;
      await route.continue();
    });
    await preview.click();
    await subject.fill("Doors changed");
    const finished = page.waitForResponse((reply) => reply.url().endsWith(`/${slug}/email`));
    release();
    await finished;
    await expect(preview).toBeEnabled();
    await expect(send).toBeDisabled();
  } finally {
    await database.query("delete from event_participants where event_slug=$1", [slug]);
    await database.query("delete from tickets where event_slug=$1", [slug]);
    await database.query("delete from events where slug=$1", [slug]);
    await database.end();
  }
});

test("door presets separate security, helpers and venue managers", async ({ page }) => {
  test.setTimeout(120000);
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const slug = `door-admin-${Date.now()}`;
  try {
    await pool.query(
      "insert into events(slug,title,status,starts_at,timezone) values ($1,'Door QA','published',now()+interval '2 days','Europe/London')",
      [slug],
    );
    await pool.query(
      "insert into ticket_types(event_slug,id,name,quantity) values ($1,'general','General',10)",
      [slug],
    );
    await unlock(page);
    await page.goto(`/admin?view=events&eventWorkspace=events&event=${slug}`);
    await waitForAppHydration(page);
    await page
      .getByRole("navigation", { name: "Door QA tools" })
      .getByRole("button", { name: "door", exact: true })
      .click();
    const check = page.getByLabel("Check people in", { exact: true });
    const ask = page.getByLabel("Request guest additions");
    await expect(check).toBeChecked();
    await expect(ask).not.toBeChecked();
    await page.getByRole("button", { name: "Venue manager", exact: true }).click();
    await expect(check).not.toBeChecked();
    await expect(ask).toBeDisabled();
    await page.getByRole("button", { name: "Trusted helper", exact: true }).click();
    await expect(ask).toBeChecked();
    await page.getByRole("button", { name: "Security", exact: true }).click();
    await page.getByLabel("Schedule access").check();
    await page.getByLabel("Name of one helper").fill("Front door");
    await page.getByRole("button", { name: "Create link", exact: true }).click();
    const pw = page.locator("input[type=password]:visible");
    await expect(pw.or(page.getByText("Just for Front door"))).toBeVisible();
    if (await pw.isVisible()) {
      await pw.fill("playwright-admin-password");
      await pw.press("Enter");
    }
    await expect(page.getByText("Just for Front door")).toBeVisible();
    await expect(page.getByText(/Scheduled for /)).toBeVisible();
    const { rows } = await pool.query(
      "select starts_at>now() as scheduled,permissions from scanner_links where event_slug=$1",
      [slug],
    );
    expect(rows).toEqual([
      {
        scheduled: true,
        permissions: {
          checkIn: true,
          requestGuests: false,
          approveRequests: false,
          addGuests: false,
        },
      },
    ]);
    await page.getByRole("button", { name: "Start now", exact: true }).click();
    await expect(page.getByText(/Scheduled for /)).toHaveCount(0);
    await page.getByLabel("Check people in", { exact: true }).first().click();
    await expect(page.getByText(/View only. Includes pending names/)).toBeVisible();
    const updated = await pool.query(
      "select starts_at,permissions from scanner_links where event_slug=$1",
      [slug],
    );
    expect(updated.rows).toEqual([
      {
        starts_at: null,
        permissions: {
          checkIn: false,
          requestGuests: false,
          approveRequests: false,
          addGuests: false,
        },
      },
    ]);
    await page.getByRole("button", { name: "Pair security phones" }).click();
    const qr = page.getByRole("img", { name: "Pair security phones" });
    await expect(qr).toBeVisible();
    const { data, info } = await sharp(await qr.screenshot())
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const url = jsQR(new Uint8ClampedArray(data), info.width, info.height)?.data;
    if (!url || !url.startsWith(new URL(page.url()).origin + "/scan/pair#pair="))
      throw Error("QR did not decode");
    const phone = await page
      .context()
      .browser()!
      .newPage({ viewport: { width: 390, height: 844 } });
    try {
      await phone.goto(url, { waitUntil: "domcontentloaded" });
      await waitForAppHydration(phone);
      await phone.getByRole("button", { name: "Pair this phone" }).click();
      await phone.waitForURL(/scan\/scn_/);
      await expect(page.getByText("Security 1", { exact: true })).toBeVisible({ timeout: 15000 });
      await page.reload();
      await waitForAppHydration(page);
      await page
        .getByRole("navigation", { name: "Door QA tools" })
        .getByRole("button", { name: "door", exact: true })
        .click();
      await expect(page.getByText(/Pairing open until/)).toBeVisible();
      await page.getByRole("button", { name: "Stop pairing" }).click();
      await expect(page.getByRole("button", { name: "Stop pairing" })).toHaveCount(0);
      await expect(qr).toHaveCount(0);
      const copied = await page.request.get(phone.url());
      expect(await copied.text()).toContain("Ask the organiser");
      await page.getByRole("button", { name: "rename", exact: true }).click();
      await page.getByLabel("Phone name").fill("Sam");
      await page.getByRole("button", { name: "Save name" }).click();
      await expect(pw.or(page.getByText("Sam", { exact: true }))).toBeVisible();
      if (await pw.isVisible()) {
        await pw.fill("playwright-admin-password");
        await pw.press("Enter");
      }
      await expect(page.getByText("Sam", { exact: true })).toBeVisible();
    } finally {
      await phone.close();
    }
  } finally {
    await pool.end();
  }
});
