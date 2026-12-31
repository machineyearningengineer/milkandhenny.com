import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "pg";
import { waitForAppHydration } from "./support/hydration";

const PATH = "/shiny-shokoto/lineup";
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

// These journeys open several devices, each with its own cold page load.
test.setTimeout(90_000);

let database: Pool;

async function resetBoard() {
  await database.query("delete from lineup_songs where added_by_dj");
  await database.query("delete from lineup_picks");
  await database.query(
    `insert into lineup_picks (slot_id, song_id)
     select slot.id, song.id from lineup_slots as slot, lineup_songs as song
      where slot.big_moment and song.must_play`,
  );
  await database.query("update lineup_slots set dj_name = null, token_hash = null, vibe = null");
  await database.query("update lineup_boards set locked = false, public_claims = true");
}

test.beforeAll(() => {
  database = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
});
test.beforeEach(resetBoard);
test.afterAll(async () => {
  await resetBoard();
  await database.end();
});

async function openBoard(browser: Browser, options = {}, path = PATH) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.goto(path);
  await waitForAppHydration(page);
  return page;
}

test("the public running order explains the sets without offering claims", async ({ browser }) => {
  await database.query("update lineup_boards set public_claims = false");
  const page = await openBoard(browser, PHONE);
  await expect(page.getByText(/Two 30-minute sets each/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^claim/i })).toHaveCount(0);
  await expect(page.getByText("Reggaeton into dancehall")).toBeVisible();
  await page.context().close();
});

async function claim(page: Page, slot: RegExp, name: string) {
  await page.getByRole("button", { name: slot }).click();
  await page.getByLabel("Your DJ name").fill(name);
  await page.getByRole("button", { name: "claim this slot", exact: true }).click();
  const link = await page.getByLabel("Private edit link").inputValue();
  await page.getByRole("button", { name: "done" }).click();
  return link;
}

const setSongs = (page: Page, time: string) =>
  page
    .getByRole("list", { name: `Songs at ${time}` })
    .getByRole("listitem")
    .locator("p:first-child");

test("a DJ claims on a phone, adds by tap and touch drag, and edits from another device", async ({
  browser,
}) => {
  const phone = await openBoard(browser, PHONE);
  const link = await claim(phone, /Claim 11:00pm/, "DJ Phone");
  await phone.getByRole("button", { name: "Add Gasolina to my slot" }).click();
  await expect(phone.locator(".lineup-tray")).toContainText("1 song");

  // Playwright has no touch drag, so send the finger through the browser's own input pipeline.
  const handle = phone.getByRole("button", { name: "Move Yo Voy" });
  await handle.scrollIntoViewIfNeeded();
  await expect(async () => {
    const box = (await handle.boundingBox())!;
    const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const touch = await phone.context().newCDPSession(phone);
    const send = (
      type: "touchStart" | "touchMove" | "touchEnd",
      points: { x: number; y: number }[],
    ) => touch.send("Input.dispatchTouchEvent", { type, touchPoints: points });
    await send("touchStart", [from]);
    for (const share of [0.2, 0.5, 0.8, 1]) {
      await send("touchMove", [{ x: from.x + 40 * share, y: from.y + (815 - from.y) * share }]);
    }
    await expect(phone.getByText("drop here to add")).toBeVisible({ timeout: 1_000 });
    await send("touchEnd", []);
    await expect(phone.locator(".lineup-tray")).toContainText("2 songs", { timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  expect(
    await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);

  const laptop = await openBoard(browser, {}, link);
  await expect(laptop.getByText("You can edit your slot on this device.")).toBeVisible();
  expect(laptop.url()).not.toContain("dj_");
  await expect(setSongs(laptop, "11:00pm")).toHaveText(["Gasolina", "Yo Voy"]);

  // Keyboard: pick up, move up, put down.
  await laptop
    .locator("[data-set-song]")
    .getByRole("button", { name: "Move Yo Voy", exact: true })
    .focus();
  await laptop.keyboard.press("Space");
  await laptop.keyboard.press("ArrowUp");
  await laptop.keyboard.press("Space");
  await expect(setSongs(laptop, "11:00pm")).toHaveText(["Yo Voy", "Gasolina"]);

  // Mouse: drag from the bank to the top of the set.
  await laptop.getByRole("button", { name: "by time" }).click();
  await laptop.getByLabel("Search or paste songs").fill("Dale Don Dale");
  const top = laptop.locator(".lineup-slot[data-drop-slot] [data-set-song]").first();
  await top.scrollIntoViewIfNeeded();
  const source = (await laptop
    .locator("[data-list-song]", { hasText: "Dale Don Dale" })
    .boundingBox())!;
  const first = (await top.boundingBox())!;
  await laptop.mouse.move(source.x + 60, source.y + 12);
  await laptop.mouse.down();
  await laptop.mouse.move(first.x + 60, first.y + 40, { steps: 6 });
  await laptop.mouse.move(first.x + 60, first.y + 6, { steps: 3 });
  await laptop.mouse.up();
  await expect(setSongs(laptop, "11:00pm")).toHaveText(["Dale Don Dale", "Yo Voy", "Gasolina"]);

  // No dragging needed: tap a song to pick it up, then tap where it goes.
  const set = laptop.getByRole("list", { name: "Songs at 11:00pm" });
  await set.getByRole("button", { name: "Move Gasolina", exact: true }).click();
  await expect(laptop.getByText("Tap where “Gasolina” goes.")).toBeVisible();
  await set.getByText("Dale Don Dale").click();
  await expect(setSongs(laptop, "11:00pm")).toHaveText(["Gasolina", "Dale Don Dale", "Yo Voy"]);
  await laptop.getByRole("button", { name: "Remove Dale Don Dale from my slot" }).click();
  await expect(setSongs(laptop, "11:00pm")).toHaveText(["Gasolina", "Yo Voy"]);
});

test("quick changes all save, and a late slot is on screen to drop on", async ({ browser }) => {
  const page = await openBoard(browser, { viewport: { width: 1280, height: 720 } });
  await claim(page, /Claim 2:00am/, "DJ Quick");
  await page.getByRole("button", { name: "by time" }).click();
  await expect(page.locator(".lineup-slot[data-drop-slot]")).toBeInViewport({ ratio: 0.4 });
  for (const title of ["Gasolina", "Yo Voy", "Quiero Bailar"]) {
    await page.getByRole("button", { name: `Add ${title} to my slot` }).click();
  }
  await expect(page.getByText("Added to 2:00am.")).toBeVisible();
  await expect(setSongs(page, "2:00am")).toHaveText(["Gasolina", "Yo Voy", "Quiero Bailar"]);
  await page.reload();
  await expect(setSongs(page, "2:00am")).toHaveText(["Gasolina", "Yo Voy", "Quiero Bailar"]);
});

test("a DJ lands on their own set and pastes a whole list into it", async ({ browser }) => {
  const page = await openBoard(browser, PHONE);
  await claim(page, /Claim 12:00am/, "DJ Paste");
  const set = page.getByRole("region", { name: "My set" });
  await expect(set).toContainText("DJ Paste");
  await expect(page.locator("[data-slot-id]")).toHaveCount(1);

  const box = page.getByLabel("Search or paste songs");
  await box.fill("1. Gasolina - Daddy Yankee\nBrand New - Someone\nhttps://youtu.be/x");
  await expect(page.getByRole("list", { name: "Songs to add" }).getByRole("listitem")).toHaveText([
    /Gasolina.*in bank/,
    /Brand New.*new/,
  ]);
  await expect(page.getByText("A link needs the song’s name beside it")).toBeVisible();
  await page.getByRole("button", { name: "Add 2 songs" }).click();
  await expect(setSongs(page, "12:00am")).toHaveText(["Gasolina", "Brand New"]);
  await expect(box).toHaveValue("");

  // One song: type it and press enter.
  await box.fill("Another One");
  await box.press("Enter");
  await expect(setSongs(page, "12:00am")).toHaveText(["Gasolina", "Brand New", "Another One"]);
  await page.reload();
  await expect(setSongs(page, "12:00am")).toHaveText(["Gasolina", "Brand New", "Another One"]);
});

test("a late claimer is told who has the slot, and a visitor cannot edit it", async ({
  browser,
}) => {
  const [early, late] = await Promise.all([openBoard(browser), openBoard(browser)]);
  await late.getByRole("button", { name: /Claim 12:00am/ }).click();
  await claim(early, /Claim 12:00am/, "DJ Early");
  await late.getByLabel("Your DJ name").fill("DJ Late");
  await late.getByRole("button", { name: "claim this slot", exact: true }).click();
  await expect(late.getByText("DJ Early got there first. Pick another open slot.")).toBeVisible();
  await expect(late.getByRole("button", { name: /Claim 12:00am/ })).toHaveCount(0);
  await expect(late.getByRole("button", { name: /^(Move|Add|Edit|Remove) / })).toHaveCount(0);

  await early.getByRole("button", { name: "Add Jogodo to my slot" }).click();
  // The tick is optimistic; the message only comes once it is saved.
  await expect(early.getByText("Added to 12:00am.")).toBeVisible();
  await late.reload();
  await expect(late.locator("[data-list-song]", { hasText: "Jogodo" })).toContainText("DJ Early");
});

test("two DJs can have the same song, and both are shown the clash", async ({ browser }) => {
  const [one, two] = await Promise.all([openBoard(browser), openBoard(browser, PHONE)]);
  await claim(one, /Claim 11:00pm/, "DJ One");
  await claim(two, /Claim 11:30pm/, "DJ Two");
  await one.getByRole("button", { name: "Add Gasolina to my slot" }).click();
  await expect(one.getByText("Added to 11:00pm.")).toBeVisible();
  await two.reload();
  await waitForAppHydration(two);
  await two.getByRole("button", { name: "Add Gasolina to my slot" }).click();
  await expect(two.getByText("Added to 11:30pm. Also DJ One at 11:00pm.")).toBeVisible();
  await expect(two.getByRole("list", { name: "Songs at 11:30pm" })).toContainText(
    "Also DJ One at 11:00pm",
  );
  // The other DJ sees it without doing anything.
  await expect(one.getByRole("list", { name: "Songs at 11:00pm" })).toContainText(
    "Also DJ Two at 11:30pm",
    { timeout: 20_000 },
  );
});

test("the night reads by time, and folds or splits by genre", async ({ browser }) => {
  const page = await openBoard(browser, { viewport: { width: 1440, height: 900 } });
  const times = page.locator("[data-slot-id]");
  await expect(times).toHaveCount(9);
  await expect(times.first()).toContainText("Abel’s mix");
  const mix = page.getByRole("list", { name: "Songs at 10:00pm" });
  await expect(mix).toBeVisible();
  await page.getByRole("button", { name: /^Hide .* at 10:00pm/ }).click();
  await expect(mix).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Show .* at 10:00pm/ })).toBeVisible();

  await page.getByRole("button", { name: "by genre" }).click();
  await expect(times).toHaveCount(0);
  const songs = page.getByRole("region", { name: "Songs by genre" });
  await expect(songs.getByText("Gasolina")).toBeVisible();
  await songs.getByRole("button", { name: /^Reggaeton/ }).click();
  await expect(songs.getByText("Gasolina")).toHaveCount(0);
  await expect(songs.getByText("Loketo")).toBeVisible();
});

test("the board is unlisted", async ({ request }) => {
  const response = await request.get(PATH);
  expect(response.headers()["x-robots-tag"]).toContain("noindex");
  expect(response.headers()["cache-control"]).toBe("private, no-store");
  expect(await response.text()).toContain("who’s on when");
  expect(await (await request.get("/sitemap.xml")).text()).not.toContain("lineup");
});

test("the short link sends people to the board, and DJs are given it", async ({
  browser,
  request,
}) => {
  const response = await request.get("/lineup", { maxRedirects: 0 });
  expect(response.status()).toBe(302);
  expect(response.headers()["location"]).toBe(PATH);
  expect(response.headers()["cache-control"]).toBe("private, no-store");

  const page = await openBoard(browser, PHONE, "/lineup");
  expect(new URL(page.url()).pathname).toBe(PATH);
  const link = await claim(page, /Claim 11:00pm/, "DJ Short");
  expect(new URL(link).pathname).toBe("/lineup");
});

test("a DJ claims inline, updates the time note, undoes it and edits their name", async ({
  browser,
}) => {
  const phone = await openBoard(browser, PHONE);
  const mix = phone.getByRole("button", { name: /Show .* at 10:00pm/ });
  await expect(mix).toContainText("Show");
  await mix.click();
  await expect(phone.getByRole("list", { name: "Songs at 10:00pm" })).toBeVisible();
  const moment = phone.locator(".lineup-slot[data-big]");
  const edges = await moment.evaluate((row) => {
    const bounds = (selector: string) => {
      const { left, right } = row.querySelector(selector)!.getBoundingClientRect();
      return [left, right];
    };
    return [
      bounds(".lineup-slot-time")[0],
      bounds(".lineup-slot-body")[1],
      ...bounds(".lineup-disclosure"),
    ];
  });
  expect(edges.slice(0, 2)).toEqual(edges.slice(2));
  await phone.getByRole("button", { name: /Claim 1:00am/ }).click();
  await expect(phone.getByRole("dialog")).toHaveCount(0);
  const name = moment.locator("h3").getByLabel("Your DJ name");
  await expect(name).toBeFocused();
  expect((await name.boundingBox())!.height).toBeLessThan(32);
  await expect(moment.getByText("Timed cues", { exact: true })).toBeVisible();
  await expect(moment.getByText("Note", { exact: true })).toBeVisible();
  await name.fill("DJ Inline");
  await phone.getByRole("button", { name: "claim this slot", exact: true }).click();
  await phone.getByRole("button", { name: "done" }).click();
  for (const [label, value] of [
    ["Note", "Sax starts on the drop"],
    ["DJ name", "Renamed"],
    ["Set title", "After hours"],
  ] as const) {
    const button = phone.getByRole("button", { name: "Edit " + label + " at 1:00am" });
    const old = await button.textContent();
    await button.click();
    await phone.getByRole("textbox", { name: label + " at 1:00am" }).fill(value);
    await phone.getByRole("button", { name: "Save " + label + " at 1:00am" }).click();
    await expect(button).toContainText(value);
    await phone.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(button).toHaveText(old!);
  }
  await phone.close();
});
test("an organiser drags a DJ and can move them back by tap", async ({ page }) => {
  await database.query("update lineup_slots set dj_name='Guest DJ' where starts_at=1380");
  await page.goto("/admin?view=events&eventWorkspace=events");
  await waitForAppHydration(page);
  const password = page.getByLabel("admin password", { exact: true });
  if (await password.isVisible()) {
    await password.fill("playwright-admin-password");
    await page.getByRole("button", { name: "unlock", exact: true }).click();
    await expect(password).toBeHidden();
  }
  await page.goto(PATH);
  await waitForAppHydration(page);
  await page.getByRole("button", { name: "timed cues", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Timed cues" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /The big moment, edit/ }).click();
  await expect(page.getByRole("dialog", { name: "Edit slot" })).toBeVisible();
  await page.keyboard.press("Escape");
  const move = page.getByRole("button", { name: "Edit DJ name at 11:00pm", exact: true });
  const dest = page.getByRole("button", { name: "Edit DJ name at 11:30pm" });
  await move.dragTo(dest);
  await expect(dest).toContainText("Guest DJ");
  await page.getByRole("button", { name: "Options at 11:30pm" }).click();
  await page.getByRole("button", { name: "Move Guest DJ", exact: true }).click();
  const original = page
    .locator(".lineup-slot")
    .filter({ has: page.getByRole("button", { name: "Edit DJ name at 11:00pm" }) });
  await original.getByRole("button", { name: /Move here/ }).click();
  await expect(original.getByRole("button", { name: "Edit DJ name at 11:00pm" })).toContainText(
    "Guest DJ",
  );
  await page.getByRole("button", { name: "Add songs at 11:00pm" }).click();
  await expect(page.getByRole("button", { name: "Finish adding at 11:00pm" })).toBeVisible();
  // A quick swipe scrolls. A held finger drags from the body of the set.
  await page.setViewportSize(PHONE.viewport);
  await move.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  const touch = await page.context().newCDPSession(page);
  await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const gesture = async (held: boolean) => {
    const start = (await move.boundingBox())!;
    const end = (await dest.boundingBox())!;
    const send = (type: "touchStart" | "touchMove" | "touchEnd", y: number) =>
      touch.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x: start.x + 12, y }],
      });
    await send("touchStart", start.y + 12);
    if (held) await page.waitForTimeout(400);
    for (const part of [0.15, 0.45, 0.85, 1])
      await send("touchMove", start.y + 12 + (held ? end.y - start.y : -100) * part);
    if (held) await expect(page.locator(".lineup-ghost")).toBeVisible({ timeout: 1000 });
    else await page.waitForTimeout(150);
    await send("touchEnd", 0);
  };
  const scroll = await page.evaluate(() => scrollY);
  await gesture(false);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(scroll);
  await expect(move).toContainText("Guest DJ");
  await page.waitForTimeout(400);
  await move.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await expect(move).toBeInViewport();
  await expect(dest).toBeInViewport();
  await gesture(true);
  await expect(dest).toContainText("Guest DJ", { timeout: 4000 });
  await page.getByRole("button", { name: /^Sax 1:00/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
});
