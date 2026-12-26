import { createHash, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { waitForAppHydration } from "./support/hydration";
test("browse publicly, verify before posting, recover draft and remove request", async ({
  page,
}) => {
  test.setTimeout(90000);
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const challenge = randomUUID(),
    token = randomUUID(),
    email = challenge + "@example.com";
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  const name = "Test track " + challenge.slice(0, 6);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/songs");
    await expect(page.locator("#words .title")).toHaveCount(24);
    await expect(page.getByRole("link", { name: "← Shiny Shokoto" })).toBeVisible();
    await expect(page.locator("#submit")).toBeDisabled();
    await expect(page.locator("#reveal")).toHaveCSS("opacity", "0");
    await page.getByLabel("Song title").fill(name);
    await expect(page.locator("#submit")).toBeDisabled();
    await page.locator("#artist").fill("  ");
    await expect(page.locator("#submit")).toBeDisabled();
    await page.locator("#artist").fill("Sample Artist");
    await expect(page.locator("#reveal")).toHaveCSS("opacity", "1");
    await page.locator("#submit").click();
    await expect(page.getByRole("heading", { name: "Request a song" })).toBeVisible({
      timeout: 15000,
    });
    expect((await pool.query("select id from lineup_songs where title=$1", [name])).rowCount).toBe(
      0,
    );
    await pool.query(
      `insert into event_person_login_challenges(id,email,email_hash,token_hash,code_hash,purpose,return_to,expires_at)
 values ($1,$2,$3,$4,$5,'sign-in','/songs?resume=1',now()+interval '15 minutes')`,
      [challenge, email, hash(email), hash(token), hash("unused")],
    );
    await page.goto(`/access/verify#challenge=${challenge}&token=${token}`);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.locator("#title")).toHaveValue(name, { timeout: 15000 });
    await page.locator("#submit").click();
    await expect(page.locator("#status")).toContainText("You requested");
    const plan = await page.context().newPage();
    await plan.goto("/lineup");
    await waitForAppHydration(plan);
    const sort = plan.getByRole("button", { name: "Most requested" });
    await sort.click();
    await expect(sort).toHaveAttribute("aria-pressed", "true");
    const first = plan.locator("#songs [data-list-song]").first();
    await expect(first).toContainText(name);
    await expect(first).toContainText("♥1");
    await expect(plan.locator("#songs")).not.toContainText(email);
    await expect(plan.getByText("Requested by")).toHaveCount(0);
    await plan.getByRole("button", { name: "by genre" }).click();
    await expect(plan.locator("[data-list-song]").filter({ hasText: name })).toContainText("♥1");
    await plan.close();
    await page.reload();
    await expect(page.locator("#status")).not.toContainText("Sign in");
    await expect(page.locator("header")).toBeHidden();
    await expect(page.getByRole("link", { name: "← my RSVP" })).toBeVisible();
    await page
      .locator("#words")
      .getByRole("button", { name: new RegExp(name) })
      .click({ timeout: 10000 });
    await expect(page.getByRole("button", { name: "Remove my request" })).toBeVisible();
    await page.locator("#close").click();
    await page.locator("#all").click();
    await expect(page.getByRole("heading", { name: "Your picks" })).toBeVisible();
    await expect(page.locator("#list")).not.toContainText(/Yours|·/);
    await page
      .locator("#list")
      .getByRole("button", { name: new RegExp(name) })
      .click();
    await page.getByRole("button", { name: "Remove my request" }).click();
    await expect(page.locator("#status")).toContainText("Request removed");
  } finally {
    await pool.query("delete from lineup_songs where title=$1", [name]);
    await pool.end();
  }
});

test("touch ripples settle without voting, opening the sleeve or starting sound", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/songs");
  const art = page.locator("#art");
  const box = (await art.boundingBox())!;
  const touch = await page.context().newCDPSession(page);
  const drag = async () => {
    for (const x of [0.5, 0.58, 0.69, 0.81]) {
      await touch.send("Input.dispatchTouchEvent", {
        type: x === 0.5 ? "touchStart" : "touchMove",
        touchPoints: [{ x: box.x + box.width * x, y: box.y + box.height * 0.49 }],
      });
    }
  };
  const lift = () => touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await drag();
  await expect
    .poll(() =>
      page
        .locator("#words text[rotate]")
        .evaluateAll((words) =>
          words.some((word) => new Set(word.getAttribute("rotate")?.split(" ")).size > 2),
        ),
    )
    .toBe(true);
  await lift();
  await expect(page.locator("#ripples circle")).toHaveCount(0);
  await expect(page.locator("#words text[rotate]")).toHaveCount(0);
  await expect(page.locator("#detail")).toBeHidden();
  await expect(page.locator("#sound")).toHaveAttribute("aria-pressed", "false");
  await page.locator("#words g").first().click();
  const disc = page.getByRole("button", { name: "Spin the record" });
  await expect(disc).toBeVisible();
  await disc.evaluate((el) =>
    el
      .closest("#detail")!
      .getAnimations()
      .forEach((a) => a.finish()),
  );
  const center = await disc.evaluate((el) => {
    const b = el.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  });
  const angle = () => disc.evaluate((el) => parseFloat(el.style.rotate));
  for (const [type, x, y] of [
    ["touchStart", 24, 0],
    ["touchMove", 0, 24],
  ] as const) {
    await touch.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: [{ x: center.x + x, y: center.y + y }],
    });
  }
  const held = await angle();
  await lift();
  await expect.poll(angle).toBeGreaterThan(held);
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await drag();
  await lift();
  await expect(page.locator("#ripples circle")).toHaveCount(0);
  await page.locator("#words g").first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
});

test("mobile labels lift clear of text and the action stays above the keyboard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/songs");
  const title = page.getByLabel("Song title"),
    artist = page.getByLabel("Artist", { exact: true });
  await title.focus();
  await page.setViewportSize({ width: 320, height: 280 });
  await title.fill("Something to dance to");
  await title.press("Enter");
  await expect(artist).toBeFocused();
  await artist.fill("Somebody");
  await expect(page.locator("#reveal")).toHaveCSS("opacity", "1");
  await expect(page.locator("#submit")).toBeInViewport({ ratio: 1 });
  for (const input of [title, artist]) {
    await expect(input).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        input.evaluate((el) => {
          const field = el.getBoundingClientRect();
          return (
            el.nextElementSibling!.getBoundingClientRect().bottom <=
            field.top + parseFloat(getComputedStyle(el).paddingTop)
          );
        }),
      )
      .toBe(true);
  }
});

test("weighted songs fit their slots with long titles and large vote counts", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const fixtures = Array.from({ length: 24 }, (_, i) => ({
    id: String(i),
    t: i % 2 ? "Wavy rhythms & big jumps " + i : "JUMP",
    a: "Sample Artist",
    n: i < 12 ? 1000 - i : 1,
    mine: i === 1,
  }));
  await page.route("**/songs", async (route) => {
    const response = await route.fetch();
    const html = (await response.text()).replace(
      /(<script type="application\/json" id="initial">)[\s\S]*?<\/script>/,
      "$1" + JSON.stringify(fixtures) + "</script>",
    );
    await route.fulfill({ response, body: html });
  });
  await page.goto("/songs");
  await expect(page.locator("#words .title")).toHaveCount(24);
  await expect(page.locator("#words .tally").first()).toHaveText("♥ 1000");
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 800 });
    const problems = await page.evaluate(() => {
      const bounds = document.querySelector("#art")!.getBoundingClientRect();
      const titles = Array.from(document.querySelectorAll("#words g"), (el) =>
        el.getBoundingClientRect(),
      );
      const disc = document.querySelector("#badge circle")!.getBoundingClientRect();
      const x = disc.left + disc.width / 2,
        y = disc.top + disc.height / 2;
      const issues: string[] = [];
      for (const [i, a] of titles.entries()) {
        if (
          Math.hypot(Math.max(0, a.left - x, x - a.right), Math.max(0, a.top - y, y - a.bottom)) <
          disc.width / 2
        )
          issues.push("disc " + i);
        if (
          a.left < bounds.left ||
          a.top < bounds.top ||
          a.right > bounds.right ||
          a.bottom > bounds.bottom
        )
          issues.push("outside " + i);
        for (const [j, b] of titles.entries()) {
          if (j > i && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top)
            issues.push(i + " and " + j);
        }
      }
      return issues;
    });
    expect(problems).toEqual([]);
  }
});

test("the two feet take turns and respect reduced motion", async ({ page }) => {
  await page.goto("/songs");
  const kicks = await page.locator("#mark .leg").evaluateAll((legs) =>
    legs.map((leg) => {
      const step = leg.getAnimations()[0];
      step.pause();
      step.currentTime = 300;
      const first = getComputedStyle(leg).transform;
      step.currentTime = 1300;
      return [first, getComputedStyle(leg).transform];
    }),
  );
  expect(kicks).toHaveLength(2);
  expect(kicks[0][0]).not.toBe(kicks[0][1]);
  expect(kicks[0]).toEqual(kicks[1].toReversed());
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator("#mark")).toHaveCSS("animation-name", "none");
});

test("unchanged cloud refreshes have no response body", async ({ request }) => {
  const initial = await request.get("/songs?tracks=1");
  expect(initial.status()).toBe(200);
  expect(initial.headers()["cache-control"]).toContain("private");
  const again = await request.get("/songs?tracks=1", {
    headers: { "If-None-Match": initial.headers().etag! },
  });
  expect(again.status()).toBe(304);
  expect(await again.body()).toHaveLength(0);
});
