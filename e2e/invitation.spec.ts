import { waitForAppHydration } from "./support/hydration";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";
import { INVITATION_DESIGNS } from "../features/invitation/types";

const SLUG = "shiny-shokoto";
const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });

async function clear() {
  await pool.query("delete from invitation_replies where event_slug = $1", [SLUG]);
  await pool.query("delete from invitation_requests where event_slug = $1", [SLUG]);
  await pool.query("delete from invitation_notes where event_slug = $1", [SLUG]);
  await pool.query("delete from invitations where event_slug = $1", [SLUG]);
  await pool.query("delete from event_participants where event_slug = $1", [SLUG]);
  await pool.query("delete from event_order_managers where event_slug = $1", [SLUG]);
  await pool.query("delete from tickets where event_slug = $1", [SLUG]);
  await pool.query("delete from events where slug = $1", [SLUG]);
}

// Each journey needs the same starting guest list, including when retried alone.
test.beforeEach(async () => {
  await clear();
  await pool.query(
    `insert into events (slug, title, status, starts_at, area)
     values ($1, 'Shiny Shokoto', 'published', now() + interval '1 day', 'London')`,
    [SLUG],
  );
  await pool.query("insert into invitations (event_slug, approval) values ($1, false)", [SLUG]);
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

for (const design of INVITATION_DESIGNS) {
  test(`the ${design} invitation opens without a fault`, async ({ page }) => {
    const faults: string[] = [];
    page.on("pageerror", (error) => faults.push(error.message));
    page.on("response", (response) => {
      if (response.status() >= 400) faults.push(`${response.status()} ${response.url()}`);
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/shiny-shokoto?design=${design}`);
    await expect(page.getByRole("button").first()).toBeVisible();
    await page.waitForTimeout(500);
    // Only the homepage offers the way past.
    await expect(page.getByRole("button", { name: /site/i })).toHaveCount(0);
    // An empty page has a button and no faults too. A plain colour squashes to next to nothing.
    await expect
      .poll(async () => (await page.screenshot()).length, { timeout: 15_000 })
      .toBeGreaterThan(20_000);
    expect(faults).toEqual([]);
  });
}

test("the invite survives a blocked stylesheet and offers a retry if a script fails", async ({
  page,
}) => {
  await page.route("**/invitation/*.css*", (route) => route.abort());
  await page.route("**/invitation/live.js*", (route) => route.abort(), { times: 1 });
  await page.goto("/shiny-shokoto?design=ring&fbclid=example");
  const help = page.getByRole("dialog", { name: "Trouble opening the invitation" });
  await expect(help).toBeVisible();
  await expect(help.getByRole("link", { name: /Email me/ })).toHaveAttribute("href", /^mailto:/);
  await expect(help.getByRole("link", { name: /shiny-shokoto/ })).toHaveAttribute(
    "href",
    /^https?:.*\/shiny-shokoto/,
  );
  await Promise.all([
    page.waitForEvent("domcontentloaded"),
    help.getByRole("button", { name: "Try again" }).click(),
  ]);
  await expect(help).toHaveCount(0);
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(185, 180, 28)");
});

test("a script Instagram adds and our policy blocks is not a broken invite", async ({ page }) => {
  // Instagram's own browser puts scripts in the page. Slow ours down so theirs fails first.
  await page.addInitScript(() => {
    new MutationObserver((_, watching) => {
      if (!document.body) return;
      watching.disconnect();
      const added = document.createElement("script");
      added.src = "https://connect.facebook.net/en_US/pcm.js";
      added.onerror = () => (document.documentElement.dataset.blocked = "yes");
      document.body.append(added);
    }).observe(document, { childList: true, subtree: true });
  });
  await page.route("https://connect.facebook.net/**", (route) => route.abort());
  await page.route("**/invitation/film.js*", async (route) => {
    await new Promise((done) => setTimeout(done, 1000));
    await route.continue();
  });
  await page.goto("/shiny-shokoto?design=film");
  await expect(page.locator("html")).toHaveAttribute("data-blocked", "yes");
  await expect(page.getByRole("link", { name: "Already RSVP’d?" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

for (const [app, userAgent, href] of [
  [
    "an iPhone",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Mobile/22H352 Instagram 460.0.0.34.63",
    /^x-safari-https?:\/\/[^/]+\/shiny-shokoto\?design=ring$/,
  ],
  [
    "Android",
    "Mozilla/5.0 (Linux; Android 16; Pixel 9; wv) AppleWebKit/537.36 Chrome/150.0.0.0 Mobile Safari/537.36 Instagram 460.0.0.34.63",
    /^intent:\/\/[^/]+\/shiny-shokoto\?design=ring#Intent;scheme=https?;.*end$/,
  ],
] as const)
  test(`a broken invite inside Instagram on ${app} links out to the browser`, async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({ baseURL, userAgent });
    const page = await context.newPage();
    await page.route("**/invitation/live.js*", (route) => route.abort());
    await page.goto("/shiny-shokoto?design=ring");
    const help = page.getByRole("dialog", { name: "Trouble opening the invitation" });
    await expect(help.getByRole("link", { name: /shiny-shokoto/ })).toHaveAttribute("href", href);
    await expect(help.getByText(/Tap the menu/)).toBeVisible();
    await context.close();
  });

test("the envelope's song starts even when the first tap lands on Abel's head", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if ((this.buffer?.duration ?? 0) > 5) document.documentElement.dataset.song = "on";
      return start.apply(this, args);
    };
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/shiny-shokoto?design=letter");
  // He never keeps still, so tap where he is rather than wait for him to stop.
  const stamp = page.locator(".stamp");
  await expect(stamp).toBeVisible();
  const box = (await stamp.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator("html")).toHaveAttribute("data-song", "on");
});

test("the film's first tap is the torch, and Skip still gets past it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 660 });
  await page.goto("/shiny-shokoto?design=film");
  const flat = await page.locator("#app").evaluate((app) => app.classList.contains("flat"));
  await page.getByRole("button", { name: "Tap to play" }).click();
  // Without a graphics card there's no torch: the door just opens.
  await expect(page.locator("#sub")).toHaveText(flat ? "Come in. You're early." : "Oi.");
  await page.getByRole("button", { name: "Skip" }).click();
  await expect(page.getByRole("heading", { name: "So, are you coming?" })).toBeVisible({
    timeout: 20_000,
  });
});

async function answer(page: Page, name: string, email: string) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  // The film's flat version: the same journey without waiting on a graphics card.
  await page.goto("/shiny-shokoto?design=film&nogl");
  // Asked once a visit, so a second answer from the same tab goes straight in.
  const still = page.getByRole("button", { name: "Keep it still" });
  if (await still.isVisible()) await still.click();
  await page.getByRole("button", { name: "Tap to go in" }).click();
  await page.getByRole("button", { name: "Skip" }).click();
  await page.getByRole("button", { name: "INVOLVE ME" }).click();
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel(/wear something shiny/i).check();
  // Forget the birthday and the button says it for you.
  await page.getByRole("button", { name: "NOW SIGN IT" }).click();
  await expect(page.getByText("Wow. Not even a happy birthday?")).toBeVisible();
  await page.getByRole("button", { name: "HAPPY BIRTHDAY, ABEL" }).click();
  await expect(page.getByLabel(/wished Abel happy birthday/i)).toBeChecked();
  await page.getByRole("button", { name: "Type it" }).click();
  await page.locator("#ty").fill("Ada");
  const answered = page.waitForResponse("**/api/invitation/reply");
  await page.getByRole("button", { name: "THAT'S ME" }).click();
  return (await (await answered).json()) as { ticket?: string; waiting?: boolean };
}

test("a guest answers, signs and comes back", async ({ page }) => {
  const { ticket } = await answer(page, "Ada Lovelace", "ada.invitation@example.com");
  await expect(page.getByRole("heading", { name: "You're in, Ada." })).toBeVisible();
  await page.getByRole("button", { name: "Invite me to the next one too" }).click();
  await expect(page.getByText("Done. You'll hear about the next one.")).toBeVisible();

  await page.goto(`/shiny-shokoto?ticket=${ticket}`);
  await expect(page.getByRole("heading", { name: "You're in, Ada." })).toBeVisible();
});

test("a guest who has to be let in is told so, with no ticket", async ({ page }) => {
  await pool.query("update invitations set approval = true where event_slug = $1", [SLUG]);
  const { ticket, waiting } = await answer(page, "Tobi B", "tobi.invitation@example.com");
  expect(waiting).toBe(true);
  expect(ticket).toBeUndefined();
  await expect(page.getByRole("heading", { name: "I've got you down, Tobi." })).toBeVisible();
  await expect(page.getByText(/when I accept your RSVP/i)).toBeVisible();
  await expect(page.getByRole("link", { name: "Join the WhatsApp" })).toHaveAttribute(
    "href",
    "https://chat.whatsapp.com/PlaywrightGroup",
  );

  // Screenshots stay private before and after a correction.
  const fixIt = page.getByRole("link", { name: "Something wrong? Fix it" });
  const dialog = page.getByRole("dialog", { name: "Fix my RSVP" });
  const email = dialog.getByLabel("Your email");
  await expect(page.locator("body")).not.toContainText("tobi.invitation@example.com");
  await fixIt.click();
  await expect(email).toHaveValue("tobi.invitation@example.com");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog.getByText("Change your email or signature first.")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
  // One save corrects both, without an inbox round trip.
  await fixIt.click();
  await email.fill("tobi.b@example.com");
  await dialog.getByLabel("Signature").pressSequentially("Tobi B");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog.getByText(/^Fixed\./)).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("tobi.b@example.com");
  await fixIt.click();
  await expect(email).toHaveValue("tobi.b@example.com");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(
    (
      await pool.query(
        "select signature from invitation_requests where event_slug=$1 and email=$2",
        [SLUG, "tobi.b@example.com"],
      )
    ).rows[0].signature,
  ).toEqual({ typed: "Tobi B" });
  // They can bring someone before they've had a yes, even after correcting their email.
  await page.getByRole("button", { name: "Add a +1" }).click();
  await page.getByLabel("Their name").fill("Zara Plus");
  await page.getByLabel("Their email").fill("zara.invitation@example.com");
  await page.getByRole("button", { name: "SEND THEIRS" }).click();
  await expect(page.getByText("I've emailed Zara their own invite.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add a +1" })).toBeHidden();
  await pool.query("update invitations set approval = false where event_slug = $1", [SLUG]);
});

test("the gold cloth keeps the last screen if the phone drops its graphics", async ({ page }) => {
  test.slow(); // the cloth is drawn without a graphics card in CI
  const faults: string[] = [];
  page.on("pageerror", (error) => faults.push(error.message));
  await page.route("**/api/invitation/reply", (route) =>
    route.fulfill({ json: { emailed: true, ticket: "x", redo: "x.y" } }),
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/shiny-shokoto?design=cloth");
  await page.getByRole("button", { name: "Keep it still" }).click();
  const press = (selector: string) => page.locator(selector).dispatchEvent("click");
  await press("#pull");
  await expect(page.locator("#yes")).toBeVisible();
  await press("#yes");
  await page.getByLabel("Full name").first().fill("Ada Lovelace");
  await page.locator("#reply [name=e]").fill("ada@example.com");
  await page.getByLabel(/wear something shiny/i).check();
  await page.getByLabel(/wished Abel happy birthday/i).check();
  await press("#reply .go");
  await page.getByRole("button", { name: "Type it" }).dispatchEvent("click");
  await page.locator("input:visible").last().fill("Ada");
  await press("#signed");
  const ending = page.getByRole("heading", { name: /You're in, Ada/ });
  await expect(ending).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() =>
    document
      .querySelector("#c")
      ?.dispatchEvent(new Event("webglcontextlost", { cancelable: true })),
  );
  await expect(ending).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/nogl/);
  expect(faults).toEqual([]);
});

test("a returning guest verifies their inbox and edits an existing RSVP", async ({ page }) => {
  // CI has no graphics card, so moving pages made each tap take seconds. Nothing here is about motion.
  await page.emulateMedia({ reducedMotion: "reduce" });
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const email = "returning@example.com",
    challenge = randomUUID(),
    token = randomUUID();
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  const path = "/shiny-shokoto?manage=1";
  await pool.query(
    `insert into invitation_requests (event_slug,email,name,design,signature) values ($1,$2,'Sam Guest','film','{"typed":"Sam"}')`,
    [SLUG, email],
  );
  await page.goto(path);
  await expect(page.getByRole("heading", { name: "Find my RSVP" })).toBeVisible();
  await pool.query(
    `insert into event_person_login_challenges(id,email,email_hash,token_hash,code_hash,purpose,return_to,expires_at)
    values ($1,$2,$3,$4,$5,'sign-in',$6,now()+interval '15 minutes')`,
    [challenge, email, hash(email), hash(token), hash("unused"), path],
  );
  await page.goto(`/access/verify#challenge=${challenge}&token=${token}`);
  await page.getByRole("button", { name: "Open my RSVP" }).click();
  // Their own page first. Changing something is one tap further.
  await expect(page.getByRole("heading", { name: "I've got you down, Sam." })).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByRole("link", { name: "Join the WhatsApp" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Message me/ })).toBeVisible();
  // They can bring someone before they've had a yes.
  await page.getByRole("link", { name: /Your \+1: Add them/ }).click();
  await page.getByLabel("Their name").fill("Remi Plus");
  await page.getByLabel("Their email").fill("remi.invitation@example.com");
  await page.getByRole("button", { name: "Send their invite" }).click();
  await expect(page.getByText("I've emailed Remi their own invite.")).toBeVisible();
  await expect(page.getByRole("link", { name: /Your \+1: Remi/ })).toBeVisible();
  // Everything opens in place: one way back, the phone's own button included, and nothing is reloaded.
  await page.evaluate(() => (document.body.dataset.same = "page"));
  await page.getByRole("link", { name: "My details" }).click();
  await expect(page.getByRole("heading", { name: "Your details" })).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "I've got you down, Sam." })).toBeVisible();
  await page.getByRole("link", { name: "My details" }).click();
  await page.getByLabel("Full name").fill("");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("alert")).toHaveText("Check your name and signature.");
  await page.getByLabel("Full name").fill("Alex Guest");
  await page.getByLabel("Signature").pressSequentially("Alex");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "I've got you down, Alex." })).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByText("Saved.")).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-same", "page");
  await page.goto("/my");
  await expect(page.getByText("Waiting for a yes.")).toBeVisible();
  await page.getByRole("link", { name: "Open my RSVP for Shiny Shokoto" }).click();
  // The older address for the same thing.
  await page.goto("/shiny-shokoto?manage=1&edit=1");
  await expect(page.getByLabel("Full name")).toHaveValue("Alex Guest");
  await page.getByRole("link", { name: "I can't make it" }).click();
  await page.getByRole("link", { name: "← my details" }).click();
  await expect(page.getByLabel("Full name")).toBeVisible();
  await page.getByRole("link", { name: "I can't make it" }).click();
  await page.getByRole("button", { name: "Take me off the list" }).click();
  await expect(page.getByText("Your RSVP has been withdrawn.")).toBeVisible();
  const kept = await pool.query(
    "select name,status from invitation_requests where event_slug=$1 and email=$2",
    [SLUG, email],
  );
  expect(kept.rows).toEqual([{ name: "Alex Guest", status: "withdrawn" }]);
  // They can after all, from the same link in their email.
  await page.goto(path);
  await expect(page.getByRole("heading", { name: "Can you make it now, Alex?" })).toBeVisible();
  await page.getByRole("button", { name: "Put me back" }).click();
  await expect(page.getByRole("heading", { name: "You're in, Alex." })).toBeVisible();
  await expect(page.getByText("You're back on.")).toBeVisible();
});

test("the phone they answered on shows where they stand, and keeps the ticket behind a sign-in", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  test.setTimeout(90_000);
  const { ticket } = await answer(page, "Tolu Bright", "tolu.invitation@example.com");
  await page.goto("/shiny-shokoto");
  await expect(page.getByRole("heading", { name: "You're in, Tolu." })).toBeVisible();
  expect(await page.content()).not.toContain(ticket);
  expect(await page.content()).not.toContain("tolu.invitation");
  await page.getByRole("link", { name: "Show my ticket" }).click();
  await waitForAppHydration(page);
  await expect(page.getByRole("heading", { name: "Find my RSVP" })).toBeVisible();
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue(
    "tolu.invitation@example.com",
  );
  await page.goto("/shiny-shokoto");
  await page.getByRole("link", { name: "Not Tolu?" }).click();
  await expect(page).toHaveURL(/\/shiny-shokoto$/);
  await expect(page.getByRole("link", { name: "Already RSVP’d?" })).toBeVisible();
});

test("a signed-in guest opens their ticket and adds a +1 without leaving their page", async ({
  page,
  baseURL,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  const email = "stages.invitation@example.com",
    challenge = randomUUID(),
    token = randomUUID();
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  const reply = await page.request.post("/api/invitation/reply", {
    headers: { origin: baseURL! },
    data: { design: "cloth", name: "Bisi Stone", email, shiny: true, signature: { typed: "Bisi" } },
  });
  expect(reply.ok()).toBe(true);
  await pool.query(
    `insert into event_person_login_challenges(id,email,email_hash,token_hash,code_hash,purpose,return_to,expires_at)
     values ($1,$2,$3,$4,$5,'sign-in','/shiny-shokoto?manage=1',now()+interval '15 minutes')`,
    [challenge, email, hash(email), hash(token), hash(challenge)],
  );
  await page.goto(`/access/verify#challenge=${challenge}&token=${token}`);
  await page.getByRole("button", { name: "Open my RSVP" }).click();
  await page.getByRole("link", { name: "Show my ticket" }).click();
  await expect(page.getByRole("img", { name: "Your code for the door" })).toBeVisible();
  const saved = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save to my phone" }).click();
  expect((await saved).suggestedFilename()).toBe("ticket.png");
  // It's all here: nothing sends them off to a second ticket.
  await expect(page.getByRole("link", { name: "Calendar: Save the date" })).toBeVisible();
  await expect(page.locator('a[href^="/ticket/"]')).toHaveCount(0);
  await page.getByRole("link", { name: "← my RSVP" }).click();
  await page.getByRole("link", { name: "Your +1: Add them" }).click();
  await page.getByLabel("Their name").fill("Kemi Stone");
  await page.getByLabel("Their email").fill("not an email");
  await page.getByRole("button", { name: "Send their invite" }).click();
  await expect(page.getByRole("alert")).toHaveText("That email doesn't look right.");
  await page.getByLabel("Their email").fill("kemi.stages@example.com");
  await page.getByRole("button", { name: "Send their invite" }).click();
  await expect(page.getByText("I've emailed Kemi their own invite.")).toBeVisible();
  await expect(page.getByText("Your +1: Kemi")).toBeVisible();
  await expect(page.getByRole("link", { name: "Your +1: Add them" })).toHaveCount(0);
  // Wrong person, then nobody after all: both are theirs to sort out until Kemi answers.
  await page.getByRole("link", { name: "Your +1: Kemi: Not answered. Change" }).click();
  await expect(page.getByRole("heading", { name: "Change your +1" })).toBeVisible();
  await page.getByLabel("Their name").fill("Tola Ade");
  await page.getByLabel("Their email").fill("tola.stages@example.com");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("I've emailed Tola their own invite.")).toBeVisible();
  await page.getByRole("link", { name: "Your +1: Tola: Not answered. Change" }).click();
  await page.getByRole("button", { name: "Take them off" }).click();
  await expect(page.getByText("They're off. You can bring somebody else.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Your +1: Add them" })).toBeVisible();
});

for (const design of INVITATION_DESIGNS) {
  test(`the ${design} dancing runs on its own, and only our pages can frame it`, async ({
    page,
  }) => {
    const faults: string[] = [];
    page.on("pageerror", (error) => faults.push(error.message));
    page.on("request", (request) => {
      if (request.url().includes("/audio/")) faults.push(request.url());
    });
    // The size it is framed at. Without a graphics chip, a desktop's worth of it takes too long.
    await page.setViewportSize({ width: 390, height: 280 });
    const response = await page.goto(`/shiny-shokoto/dance?design=${design}`);
    expect(response!.headers()["x-frame-options"]).toBe("SAMEORIGIN");
    await page.waitForTimeout(700);
    await expect(page.getByRole("button")).toHaveCount(0);
    expect(faults).toEqual([]);
  });
}

test("a code signs somebody in on its last character, and a passkey replaces it next time", async ({
  page,
  context,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  test.setTimeout(90_000);
  const email = `passkey-${Date.now()}@example.com`;
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  // As access.server.ts makes it, with the secret playwright.config.ts gives the app.
  const codeHash = createHmac("sha256", "playwright-auth-secret-at-least-thirty-two-characters")
    .update("milkandhenny/attendee-code/v1:ABCD2345")
    .digest("hex");
  await pool.query(
    `insert into invitation_requests (event_slug,email,name,design,signature) values ($1,$2,'Ife Stone','ring','{"typed":"Ife"}')`,
    [SLUG, email],
  );
  await pool.query(
    `insert into event_person_login_challenges(id,email,email_hash,token_hash,code_hash,purpose,return_to,expires_at)
     values ($1,$2,$3,$4,$5,'sign-in','/shiny-shokoto?manage=1',now()+interval '15 minutes')`,
    [randomUUID(), email, hash(email), hash(randomUUID()), codeHash],
  );
  const devtools = await context.newCDPSession(page);
  await devtools.send("WebAuthn.enable");
  const { authenticatorId } = await devtools.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  // A passkey belongs to a name, not to an IP address.
  const access = new URL(
    "/access?returnTo=%2Fshiny-shokoto%3Fmanage%3D1",
    test.info().project.use.baseURL,
  );
  access.hostname = "localhost";
  await page.goto(access.href);
  await waitForAppHydration(page);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByText("I already have a code").click();
  await page.getByLabel("Code from the email").pressSequentially("abcd2345");
  await expect(page.getByRole("heading", { name: "Skip the code next time?" })).toBeVisible();
  await page.getByRole("button", { name: /^Set up a passkey/ }).click();
  await expect(page.getByRole("heading", { name: "I've got you down, Ife." })).toBeVisible({
    timeout: 15_000,
  });

  // The account page can prove it works, and the email about it can take it away.
  await page.goto(new URL("/my", access).href);
  await waitForAppHydration(page);
  await page.getByRole("link", { name: "Signing in" }).click();
  await page.getByRole("button", { name: /^test / }).click();
  await expect(page.getByText("It works. You can sign in with this one.")).toBeVisible();
  await page.getByRole("button", { name: /^edit / }).click();
  // A refresh stays where they were.
  await page.reload();
  await waitForAppHydration(page);
  await page.getByLabel("Name").fill("My phone");
  await page.getByRole("button", { name: "save" }).click();
  await expect(page.getByRole("button", { name: "test My phone" })).toBeVisible();

  await context.clearCookies();
  // A real phone waits for the button. This one would answer the email box's own prompt first.
  const touch = (enabled: boolean) =>
    devtools.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId, enabled });
  await touch(false);
  await page.goto(access.href);
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  // It only touches prompts that open after this, so let the email box's own one open first.
  await page.waitForLoadState("networkidle");
  await touch(true);
  await page.getByRole("button", { name: "Use my passkey" }).click();
  await expect(page.getByRole("heading", { name: "I've got you down, Ife." })).toBeVisible({
    timeout: 15_000,
  });

  const { rows } = await pool.query(
    `select passkey.id::text from person_passkeys passkey
       join event_person_identifiers mine on mine.person_id = passkey.person_id
      where mine.email_address = $1`,
    [email],
  );
  process.env.AUTH_SECRET = "playwright-auth-secret-at-least-thirty-two-characters";
  const { createSecureToken } = await import("../features/attendee-access/secure-link.server");
  const token = createSecureToken({ kind: "passkey", id: rows[0].id });
  await page.goto(new URL(`/access/secure#${token}`, access).href);
  await expect(page.getByRole("heading", { name: "Remove this passkey?" })).toBeVisible();
  await expect(page).toHaveURL(/\/access\/secure$/);
  await page.getByRole("button", { name: "Remove it" }).click();
  await expect(page.getByRole("heading", { name: "It’s gone." })).toBeVisible();
  await page.goto(new URL("/my", access).href);
  await expect(page.getByRole("heading", { name: /sign in|Welcome back/ })).toBeVisible();
});

test("a guest adds their +1 from the email, and Abel sees who's bringing who", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  test.setTimeout(90_000);
  const { ticket } = await answer(page, "Bola Reed", "bola.invitation@example.com");
  // The email's "Make a clip" makes that the button to press.
  await page.goto(`/shiny-shokoto?ticket=${ticket}&clip=1&nogl&design=film`);
  await expect(page.getByRole("button", { name: "Make a clip", exact: true })).toBeVisible();
  // The email's "Add my +1" lands on the form.
  await page.goto(`/shiny-shokoto?ticket=${ticket}&bring=1&nogl&design=film`);
  await page.getByLabel("Their name").fill("Kemi Ade");
  await page.getByLabel("Their email").fill("kemi.invitation@example.com");
  await page.getByLabel(/Who are they/).fill("my sister");
  await page.getByRole("button", { name: "SEND THEIRS" }).click();
  await expect(page.getByText("I've emailed Kemi their own invite.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add a +1" })).toBeHidden();

  await pool.query(
    `insert into invitation_requests (event_slug,email,name,design,signature) values ($1,$2,'Alex Example','ring','{"typed":"Alex"}')`,
    [SLUG, "alex.invitation@example.com"],
  );
  await page.goto("/admin?view=events&eventWorkspace=events");
  await waitForAppHydration(page);
  const password = page.getByLabel("admin password", { exact: true });
  await password.fill("playwright-admin-password");
  await page.getByRole("button", { name: "unlock", exact: true }).click();
  await expect(password).toBeHidden();
  await page.goto(`/admin?view=events&eventWorkspace=events&event=${SLUG}`);
  await waitForAppHydration(page);
  await page
    .getByRole("navigation", { name: "Shiny Shokoto tools" })
    .getByRole("button", { name: "invitation", exact: true })
    .click();
  const plusOnes = page.getByRole("list", { name: "Bola Reed's +1s" });
  await expect(plusOnes).toContainText("Kemi Ade", { timeout: 15000 });
  await expect(plusOnes).toContainText("Bola’s +1: “my sister”");
  await expect(plusOnes).toContainText("not answered");
  await expect(
    page.getByRole("link", { name: "Preview Bola Reed’s film invitation" }),
  ).toHaveAttribute("href", "/shiny-shokoto?design=film");
  await plusOnes.getByRole("button", { name: "Edit Kemi Ade’s email" }).click();
  await expect(plusOnes.getByRole("button", { name: "save and send again" })).toBeVisible();
  await plusOnes.getByRole("button", { name: "cancel" }).click();
  await page.getByRole("button", { name: "Edit Bola Reed’s phone number" }).click();
  await page.getByLabel("Bola Reed’s phone number", { exact: true }).fill("07700900888");
  // Signing in a moment ago counts, so going down the list never asks again.
  await page.getByRole("textbox", { name: "Bola Reed’s phone number" }).press("Enter");
  await expect(page.getByRole("button", { name: "Edit Bola Reed’s phone number" })).toHaveText(
    "07700900888",
  );
  await page.getByRole("button", { name: "Edit Alex Example’s name" }).click();
  const rename = page.getByRole("textbox", { name: "Alex Example’s name" });
  await rename.fill("Alex Guest");
  // Signed out halfway through: signing in again on the same page finishes what was pressed.
  await page.context().clearCookies();
  await rename.press("Enter");
  const signedOut = page.getByRole("dialog", { name: "You’ve been signed out" });
  await signedOut.getByLabel("Admin password", { exact: true }).fill("not the password");
  await signedOut.getByRole("button", { name: "verify", exact: true }).click();
  await expect(signedOut).toContainText("That didn’t work");
  await signedOut.getByLabel("Admin password", { exact: true }).fill("playwright-admin-password");
  await signedOut.getByRole("button", { name: "verify", exact: true }).click();
  await expect(signedOut).toBeHidden();
  await page.getByRole("button", { name: "Edit Alex Guest’s email" }).click();
  const address = page.getByRole("textbox", { name: "Alex Guest’s email" });
  await address.fill("alex.corrected@example.com");
  await page.getByRole("button", { name: "save and send again" }).click();
  await expect(page.getByRole("button", { name: "Edit Alex Guest’s email" })).toHaveText(
    "alex.corrected@example.com",
  );
  await page.getByRole("searchbox", { name: "Search guests" }).fill("sister");
  await expect(page.getByText("Bola Reed is in, and bringing")).toBeVisible();
});

test("a note from a phone reaches the wall", async ({ page }) => {
  const token = "nte_abcdefghijklmnopqrst";
  await pool.query(
    "update invitations set note_token = $2, wall_token = 'wal_abcdefghijklmnopqrstuvwxyz1' where event_slug = $1",
    [SLUG, token],
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/note/${token}`);
  await page.getByRole("textbox").first().fill("Happy birthday");
  await page.getByRole("textbox").last().fill("Ada");
  await page.getByRole("button").first().click();
  await expect
    .poll(async () => {
      const response = await page.request.get(
        "/api/invitation/wall/wal_abcdefghijklmnopqrstuvwxyz1",
      );
      return ((await response.json()) as { notes: unknown[] }).notes;
    })
    .toMatchObject([{ name: "Ada", body: "Happy birthday" }]);
});

test("the homepage switch, with no way past it, and the wall", async ({ page, context }) => {
  // Eight page loads, most of them heavy, take over 30 seconds on a slow CI machine.
  test.setTimeout(90_000);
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
  for (const design of INVITATION_DESIGNS) {
    await page.goto(`/?design=${design}`);
    await expect(page.locator("#invitation")).toBeAttached();
    await expect(page.getByRole("button", { name: /site/i })).toBeHidden();
  }

  await context.addCookies([{ name: "mh-site", value: "1", url: new URL(page.url()).origin }]);
  await page.goto("/");
  await expect(page.locator("#invitation")).toBeAttached();

  await page.goto("/?site=1");
  await expect(page.getByText("thoughts, stories, and things worth sharing")).toBeVisible();

  await page.goto("/wall/wal_abcdefghijklmnopqrstuvwxyz0");
  await expect(page.getByText(/signed/).first()).toBeVisible();
  await pool.query("update invitations set takeover = false where event_slug = $1", [SLUG]);
});

test("the link on the printed stickers opens the invitation, and can be moved later", async ({
  request,
}) => {
  const response = await request.get("/hi", { maxRedirects: 0 });
  // Temporary: a permanent one would be remembered by phones and couldn't be pointed elsewhere.
  expect(response.status()).toBe(302);
  expect(response.headers()["location"]).toBe("/shiny-shokoto");
  expect(response.headers()["cache-control"]).toBe("private, no-store");
});

test("filtered guest approvals keep +1s independent and remember only filters", async ({
  page,
}) => {
  test.setTimeout(150000);
  await pool.query(
    `insert into invitation_requests (event_slug,email,name,design,signature) values
 ($1,'batchhost@example.com','Batch Host','ring','{"typed":"Host"}'),
 ($1,'child@example.com','Extra Guest','film','{"typed":"Extra"}'),
 ($1,'batchtwo@example.com','Batch Two','ring','{"typed":"Two"}')`,
    [SLUG],
  );
  await pool.query(
    `insert into invitation_plus_ones(request_id,guest_name,guest_email)
 select id,'Extra Guest','child@example.com' from invitation_requests where event_slug=$1 and email='batchhost@example.com'`,
    [SLUG],
  );
  await page.goto("/admin?view=events&eventWorkspace=events");
  await waitForAppHydration(page);
  await page.getByLabel("admin password", { exact: true }).fill("playwright-admin-password");
  await page.getByRole("button", { name: "unlock", exact: true }).click();
  await expect(page.getByLabel("admin password", { exact: true })).toBeHidden();
  const open = async () => {
    await page.goto(`/admin?view=events&eventWorkspace=events&event=${SLUG}`);
    await waitForAppHydration(page);
    await page
      .getByRole("navigation", { name: "Shiny Shokoto tools" })
      .getByRole("button", { name: "invitation", exact: true })
      .click();
  };
  await open();
  const button = (name: RegExp) => page.getByRole("button", { name });
  const search = page.getByRole("searchbox", { name: "Search guests" });
  await button(/^signature board$/).click();
  const board = page.getByRole("dialog", { name: "Signature board" });
  await expect(board.locator("canvas")).toBeVisible();
  await expect(board).toContainText("0 signatures");
  await pool.query(
    `insert into invitation_requests (event_slug,email,name,design,signature) values
     ($1,'drawing@example.com','Drawing','ring','{"aspect":1,"strokes":[[[0,0],[1,1],[0,1]]]}')`,
    [SLUG],
  );
  await expect(board).toContainText("1 signature", { timeout: 45000 });
  await board.getByLabel("include typed names").check();
  await expect(board).toContainText("4 signatures");
  await button(/^Cream$/).click();
  for (const [format, w, h] of [
    ["Story", 1080, 1920],
    ["print", 3000, 4243],
  ] as const) {
    const done = page.waitForEvent("download");
    await button(new RegExp("save " + format + " PNG")).click();
    const file = await done;
    expect(file.suggestedFilename()).toContain("cream");
    const image = await (await import("sharp")).default(await file.path()).metadata();
    expect([image.width, image.height]).toEqual([w, h]);
  }
  await board.press("Escape");
  await pool.query(
    "delete from invitation_requests where event_slug=$1 and email='drawing@example.com'",
    [SLUG],
  );
  await button(/^signature board$/).click();
  await expect(button(/^Cream$/)).toHaveAttribute("aria-pressed", "true");
  await expect(board.getByLabel("include typed names")).not.toBeChecked();
  await board.getByRole("button", { name: "close" }).click();
  const extra = page.getByRole("checkbox", { name: "Select Extra Guest" });
  await button(/^Sort guests$/).click();
  await page.getByRole("option", { name: "newest first" }).click();
  await button(/^waiting \d/).click();
  await search.fill("Batch");
  await button(/^Select all matching \(2\)/).click();
  await expect(extra).not.toBeChecked();
  await extra.check();
  await expect(page.getByText(/3 selected/)).toBeVisible();
  await page.goto("/admin");
  await waitForAppHydration(page);
  await expect(page).toHaveURL(/tab=invitation/);
  await expect(button(/^waiting \d/)).toHaveAttribute("aria-pressed", "true");
  await expect(button(/^Sort guests$/)).toContainText("newest first");
  const nav = page.getByRole("navigation", { name: "Admin", exact: true });
  await nav.getByRole("button", { name: "messages", exact: true }).click();
  await expect(page).toHaveURL(/view=communications/);
  // The URL changes before the new area finishes loading. Tapping an active area goes home.
  await expect(nav.getByRole("button", { name: "messages", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
    { timeout: 15000 },
  );
  await nav.getByRole("button", { name: "events", exact: true }).click();
  await expect(page).toHaveURL(/tab=invitation/);
  await expect(button(/^Sort guests$/)).toContainText("newest first");
  await expect(search).toHaveValue("");
  await expect(extra).not.toBeChecked();
  await page.setViewportSize({ width: 390, height: 844 });
  await search.fill("Batch");
  await button(/^Select primary guests only/).click();
  await page.getByRole("checkbox", { name: "Select Batch Two" }).uncheck();
  await button(/^Let in selected/).click();
  await expect(page.getByRole("dialog")).toContainText("1 associated +1 stays pending");
  await button(/^cancel$/i).click();
  await page.getByRole("checkbox", { name: "Select Batch Two" }).check();
  await button(/^Let in selected/).click();
  await expect(page.getByRole("dialog")).toContainText("2 ticket emails");
  await button(/^Let them in$/).click();
  await expect
    .poll(
      async () =>
        (
          await pool.query(
            "select status from invitation_requests where event_slug=$1 and email in ('batchhost@example.com','child@example.com','batchtwo@example.com') order by email",
            [SLUG],
          )
        ).rows.map((r) => r.status),
      { timeout: 20000 },
    )
    .toEqual(["in", "in", "waiting"]);
  await expect(button(/^Let in selected/)).toHaveCount(0);
  await search.clear();
  await expect(extra).not.toBeChecked();
  await button(/^Select \+1s only/).click();
  await expect(extra).toBeChecked();
  await button(/^Reset filters/).click();
  await expect(extra).not.toBeChecked();
  await expect(button(/^Sort guests$/)).toContainText("waiting longest first");

  // Back to waiting: no ticket, clearly marked, and never swept up by select all.
  await page.getByRole("button", { name: "Move Batch Host back to waiting" }).click();
  const moving = page.getByRole("dialog", { name: "Move Batch Host back to waiting?" });
  await expect(moving.getByRole("checkbox", { name: "Email them to say so" })).not.toBeChecked();
  await moving.getByRole("button", { name: "Move them back" }).click();
  await expect(page.getByText("was in before")).toHaveCount(1);
  await button(/^Select all matching/).click();
  await expect(page.getByRole("checkbox", { name: "Select Batch Host" })).not.toBeChecked();
  await expect(extra).toBeChecked();
  await button(/^Clear selection$/).click();

  // Somebody who can't make it is kept, out of the queue, and can still be let in.
  await button(/^Mark Batch Two as can't make it$/).click();
  const dropping = page.getByRole("dialog", { name: "Batch Two can't make it?" });
  await expect(dropping).toContainText("They aren't emailed");
  await dropping.getByRole("button", { name: "They can't make it" }).click();
  await button(/^can't make it \d+$/).click();
  await expect(button(/^Edit Batch Two’s name$/)).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Select Batch Two" })).toHaveCount(0);
  await button(/^Let Batch Two in after all$/).click();
  await expect(page.getByRole("status").filter({ hasText: "Batch Two is in" })).toBeVisible();
  await button(/^Reset filters/).click();
  // Removing for good is the only thing that blocks them, and it can be lifted.
  await button(/^Remove Batch Two for good$/).click();
  await page
    .getByRole("dialog", { name: "Remove Batch Two for good?" })
    .getByRole("button", { name: "Remove for good" })
    .click();
  await button(/^Let Batch Two RSVP again$/).click();
  await page.getByRole("dialog").getByRole("button", { name: "Let them RSVP" }).click();
  await button(/^can't make it \d+$/).click();
  await expect(button(/^Let Batch Two in after all$/)).toBeVisible();
  await button(/^Reset filters/).click();

  // A filter left on from last time can't make somebody look missing.
  await button(/^Invitation version$/).click();
  await page.getByRole("option", { name: "film", exact: true }).click();
  await expect(page.getByText(/^Filtered to film: \d+ of \d+$/)).toBeVisible();
  const outside = page.getByRole("region", { name: "Found outside your filters" });
  await expect(outside).toHaveCount(0);
  await search.fill("batch two");
  await expect(outside.getByRole("button", { name: "Edit Batch Two’s name" })).toBeVisible();
  await expect(page.getByText("nobody matches that")).toHaveCount(0);
  await button(/^Reset filters/).click();

  await page.goto("/admin?view=operations&operationsTab=preview");
  await waitForAppHydration(page);
  const dark = page.getByRole("checkbox", { name: "dark theme" });
  const phone = page.getByRole("checkbox", { name: "phone width" });
  await dark.check();
  await phone.uncheck();
  await page.reload();
  await waitForAppHydration(page);
  await expect(dark).toBeChecked();
  await expect(phone).not.toBeChecked();
  await button(/^reset my admin views$/i).click();
  await button(/^reset views$/i).click();
  await expect(dark).not.toBeChecked();
  await expect(phone).toBeChecked();
});
