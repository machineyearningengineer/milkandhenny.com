import { randomBytes } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";
import { waitForAppHydration } from "./support/multiplayer";

/** The scanner ignores the same code for 2.5 seconds, because a camera reads it many times. */
const REPEAT_SCAN_MS = 2_600;
/** A little longer than the scanner takes to stop treating a second tap as a double tap. */
const DOUBLE_TAP_MS = 600;

const database = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
const guests = ["Alice Early", "Bobby Late", "Cara Solo"] as const;
type Guest = (typeof guests)[number];

let eventSlug: string;
let scannerPath: string;
let tickets: Record<Guest, string>;

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  const suffix = randomBytes(4).toString("hex");
  const token = `scn_${randomBytes(20).toString("hex")}`;
  eventSlug = `door-scanner-${suffix}`;
  scannerPath = `/scan/${token}`;
  tickets = {
    "Alice Early": `A${suffix.toUpperCase()}0000000`,
    "Bobby Late": `B${suffix.toUpperCase()}0000000`,
    "Cara Solo": `C${suffix.toUpperCase()}0000000`,
  };
  await database.query(
    `insert into events (slug,title,status,starts_at,timezone)
     values ($1,'Door scanner QA','published',now(),'Europe/London')`,
    [eventSlug],
  );
  await database.query(
    `insert into ticket_types (event_slug,id,name,quantity) values ($1,'standard','Standard',10)`,
    [eventSlug],
  );
  for (const guest of guests) {
    await database.query(
      `insert into tickets (id,event_slug,ticket_type_id,holder_name,order_id)
       values ($1,$2,'standard',$3,$4)`,
      [tickets[guest], eventSlug, guest, `order-${tickets[guest]}`],
    );
  }
  await database.query(
    `insert into scanner_links (token,label,event_slug) values ($1,'Front door',$2)`,
    [token, eventSlug],
  );
});

test.afterAll(async () => {
  await database.end();
});

async function openDoor(page: Page) {
  await page.goto(scannerPath);
  await waitForAppHydration(page);
}

/** The list loads once more as the page opens. Waiting for it leaves later news to the scans. */
async function openDoorWithList(page: Page) {
  const loaded = page.waitForResponse(async (response) =>
    response.url().includes("/_serverFn/")
      ? (await response.text()).includes("manifestHashes")
      : false,
  );
  await openDoor(page);
  await loaded;
}

/** The phone still believes it is connected, as it does on venue wifi that has stopped working. */
async function failWifi(page: Page) {
  await page.route("**/_serverFn/**", (route) => route.abort());
}

/** Alice and Bobby wait on the phone, then Alice is sent and Bobby's request hangs. */
async function sendAliceWhileBobbyWaits(page: Page) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let holding = false;

  await openDoorWithList(page);
  await failWifi(page);
  for (const guest of ["Alice Early", "Bobby Late"] as const) {
    await scan(page, guest);
    await expect(result(page)).toContainText(guest);
    await expect(result(page)).toContainText("Let them in");
  }
  await page.unroute("**/_serverFn/**");
  await page.route("**/_serverFn/**", async (route) => {
    if (!holding && route.request().postData()?.includes(tickets["Bobby Late"])) {
      holding = true;
      await held;
    }
    await route.continue();
  });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => holding).toBe(true);
  expect(await checkedInAt("Alice Early")).not.toBeNull();
  return release;
}

async function scan(page: Page, guest: Guest) {
  const finder = page.getByLabel("find a guest");
  await finder.fill(tickets[guest]);
  await finder.press("Enter");
}

function result(page: Page) {
  return page.locator(".scanner-result");
}

async function setCheckedIn(guest: Guest, at: string | null) {
  await database.query("update tickets set redeemed_at = $2 where id = $1", [tickets[guest], at]);
}

async function checkedInAt(guest: Guest): Promise<Date | null> {
  const { rows } = await database.query<{ redeemed_at: Date | null }>(
    "select redeemed_at from tickets where id = $1",
    [tickets[guest]],
  );
  return rows[0]?.redeemed_at ?? null;
}

/** Guests this phone still has to send, oldest first. */
function waitingGuests(page: Page): Promise<string[]> {
  return page.evaluate((slug) => {
    const shift = JSON.parse(sessionStorage.getItem(`mah:door-shift:v1:${slug}`) ?? "{}");
    return (shift.queue ?? []).map((entry: { ticketId: string }) => entry.ticketId);
  }, eventSlug);
}

function clock(page: Page, at: Date) {
  return page.evaluate(
    (iso) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }),
    at.toISOString(),
  );
}

test("a checked-in guest still shows as inside", async ({ page, context }) => {
  await openDoor(page);
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("checked in");
  await expect(result(page)).toContainText("Standard");
  const at = await checkedInAt("Alice Early");
  expect(at).not.toBeNull();

  await context.setOffline(true);
  await page.waitForTimeout(REPEAT_SCAN_MS);
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("already checked in");
  await expect(result(page)).toContainText("Already scanned in at");

  await scan(page, "Bobby Late");
  await expect(result(page)).toContainText("Let them in");
  await context.setOffline(false);
  await expect.poll(() => checkedInAt("Bobby Late")).not.toBeNull();
  expect(await checkedInAt("Alice Early")).toEqual(at);
});

test("a guest checked in on another phone shows as inside", async ({ page }) => {
  await openDoorWithList(page);
  await expect(page.getByText("0/3")).toBeVisible();
  const at = new Date(Date.now() - 20 * 60_000);
  await setCheckedIn("Alice Early", at.toISOString());
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText(`Already scanned in at ${await clock(page, at)}`);

  await failWifi(page);
  await page.waitForTimeout(REPEAT_SCAN_MS);
  await scan(page, "Alice Early");
  await expect(page.getByText("offline — scanning against the downloaded list")).toBeVisible();
  await expect(result(page)).toContainText("already checked in");
  await expect(result(page)).toContainText(`Already scanned in at ${await clock(page, at)}`);
});

test("a slow list refresh keeps recent check-ins", async ({ page, context }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let refreshRead = false;
  await page.route("**/_serverFn/**", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    refreshRead = true;
    await held;
    await route.fulfill({ response });
  });
  await openDoor(page);
  await expect.poll(() => refreshRead).toBe(true);
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("Standard");
  await expect(page.getByText("1/3")).toBeVisible();

  const refreshed = page.waitForResponse((response) => response.request().method() === "GET");
  release();
  await (await refreshed).finished();
  // The refreshed count is older than the scan, which shows the list has been applied.
  await expect(page.getByText("0/3")).toBeVisible();

  await context.setOffline(true);
  await page.waitForTimeout(REPEAT_SCAN_MS);
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("already checked in");
});

test("staff can let a guest back in", async ({ page, context }) => {
  await setCheckedIn("Alice Early", new Date(Date.now() - 20 * 60_000).toISOString());
  await openDoorWithList(page);
  await expect(page.getByText("1/3")).toBeVisible();
  await context.setOffline(true);
  await setCheckedIn("Alice Early", null);
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("already checked in");

  await page.getByRole("button", { name: "let in anyway" }).click();
  await expect(result(page)).toContainText("already checked in");
  await page.waitForTimeout(DOUBLE_TAP_MS);
  await page.getByRole("button", { name: "sure? tap again" }).click();
  await expect(result(page)).toContainText("Let them in");
  await expect(page.getByText("1/3")).toBeVisible();

  await page.waitForTimeout(REPEAT_SCAN_MS);
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("already checked in");
  await expect(page.getByRole("button", { name: "let in anyway" })).toHaveCount(0);

  await context.setOffline(false);
  await expect.poll(() => checkedInAt("Alice Early")).not.toBeNull();
});

test("a reload keeps the guest list up to date", async ({ page, context }) => {
  await setCheckedIn("Alice Early", new Date().toISOString());
  await openDoor(page);
  await page.route("**/_serverFn/**", (route) => route.abort());
  await scan(page, "Bobby Late");
  await expect(result(page)).toContainText("Let them in");
  expect(await checkedInAt("Bobby Late")).toBeNull();

  await setCheckedIn("Alice Early", null);
  await setCheckedIn("Cara Solo", new Date().toISOString());
  await page.unroute("**/_serverFn/**");
  await page.reload();
  await waitForAppHydration(page);
  await expect.poll(() => checkedInAt("Bobby Late")).not.toBeNull();

  await context.setOffline(true);
  await scan(page, "Cara Solo");
  await expect(result(page)).toContainText("already checked in");
  await scan(page, "Bobby Late");
  await expect(result(page)).toContainText("already checked in");
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("Let them in");
});

test("a waiting guest shows as inside", async ({ page }) => {
  await openDoorWithList(page);
  await failWifi(page);
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("Let them in");

  await page.unroute("**/_serverFn/**");
  await page.waitForTimeout(REPEAT_SCAN_MS);
  expect(await checkedInAt("Alice Early")).toBeNull();
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("already checked in");
  await expect(page.getByRole("button", { name: "let in anyway" })).toHaveCount(0);

  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => checkedInAt("Alice Early")).not.toBeNull();
});

test("several waiting guests are sent in turn", async ({ page }) => {
  const release = await sendAliceWhileBobbyWaits(page);
  await page.waitForTimeout(REPEAT_SCAN_MS);
  expect(await checkedInAt("Bobby Late")).toBeNull();
  await scan(page, "Bobby Late");
  await expect(result(page)).toContainText("already checked in");

  release();
  await expect.poll(() => checkedInAt("Bobby Late")).not.toBeNull();
});

test("a guest can come back in while others wait", async ({ page }) => {
  const release = await sendAliceWhileBobbyWaits(page);
  await setCheckedIn("Alice Early", null);
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("Alice Early");
  await expect(result(page)).toContainText("Standard");
  expect(await checkedInAt("Alice Early")).not.toBeNull();
  release();
});

test("letting a guest back in needs two separate taps", async ({ page, context }) => {
  await setCheckedIn("Alice Early", new Date().toISOString());
  await setCheckedIn("Cara Solo", new Date().toISOString());
  await openDoor(page);
  await context.setOffline(true);
  const first = page.getByRole("button", { name: "let in anyway" });
  const second = page.getByRole("button", { name: "sure? tap again" });

  await scan(page, "Alice Early");
  await first.dblclick();
  await page.waitForTimeout(DOUBLE_TAP_MS);
  await expect(second).toBeVisible();
  await expect(result(page)).toContainText("already checked in");
  await scan(page, "Cara Solo");
  await expect(result(page)).toContainText("Cara Solo");
  await expect(first).toBeVisible();

  await first.click();
  await expect(second).toBeVisible();
  await expect(first).toBeVisible({ timeout: 8_000 });
  await expect(result(page)).toContainText("already checked in");
});

test("a group check-in names anyone who was not let in", async ({ page }) => {
  await database.query("update tickets set order_id = $2 where id = $1", [
    tickets["Bobby Late"],
    `order-${tickets["Alice Early"]}`,
  ]);
  await openDoorWithList(page);
  await setCheckedIn("Bobby Late", new Date().toISOString());
  await scan(page, "Alice Early");
  await page.getByRole("button", { name: "select everyone" }).click();
  await page.getByRole("button", { name: "check in 2" }).click();
  await expect(result(page)).toContainText("1 of 2 checked in");
  await expect(result(page)).toContainText("Already inside: Bobby Late.");
});

test("a group member who is already checked in is not offered again", async ({ page }) => {
  await database.query("update tickets set order_id = $2 where event_slug = $1", [
    eventSlug,
    `order-${tickets["Alice Early"]}`,
  ]);
  await openDoorWithList(page);
  await failWifi(page);
  await scan(page, "Alice Early");
  await page.getByRole("button", { name: "check in 1" }).click();
  await expect(result(page)).toContainText("will sync when back online");

  // Lists still load after the reload, and do not have Alice on them yet.
  await page.unroute("**/_serverFn/**");
  await page.route("**/_serverFn/**", (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue(),
  );
  await page.reload();
  await waitForAppHydration(page);
  await expect(page.getByText("0/3")).toBeVisible();
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("already checked in");
  await expect(page.getByRole("button", { name: "select everyone" })).toHaveCount(0);
});

test("everyone in a large group is checked in", async ({ page }) => {
  test.setTimeout(240_000);
  const suffix = eventSlug.slice(-8).toUpperCase();
  const groups = [0, 1, 2, 3].map((group) =>
    Array.from({ length: 10 }, (_, guest) => `G${suffix}00000${group}${guest}`),
  );
  for (const [index, group] of groups.entries()) {
    await database.query(
      `insert into tickets (id,event_slug,ticket_type_id,holder_name,order_id)
       select id,$2,'standard','Guest ' || id,$3 from unnest($1::text[]) id`,
      [group, eventSlug, `order-${suffix}-${index}`],
    );
  }
  await openDoorWithList(page);
  await failWifi(page);
  // A slow phone can still be saving one guest when the next is checked in.
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setCPUThrottlingRate", { rate: 20 });

  const waiting: string[] = [];
  for (const group of groups) {
    const finder = page.getByLabel("find a guest");
    await finder.fill(group[0]);
    await finder.press("Enter");
    await page.getByRole("button", { name: "select everyone" }).click();
    await page.getByRole("button", { name: "check in 10" }).click();
    await expect(result(page)).toContainText("10 guests", { timeout: 30_000 });
    waiting.push(...group);
    await expect.poll(() => waitingGuests(page), { timeout: 15_000 }).toEqual(waiting);
  }

  await session.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await page.unroute("**/_serverFn/**");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect
    .poll(
      async () => {
        const { rows } = await database.query<{ id: string }>(
          "select id from tickets where event_slug = $1 and redeemed_at is not null order by id",
          [eventSlug],
        );
        return rows.map((row) => row.id);
      },
      { timeout: 30_000 },
    )
    .toEqual(waiting);
});

test("repeat scans of one guest agree", async ({ page }) => {
  await openDoorWithList(page);
  const waiting: (() => void)[] = [];
  await page.route("**/_serverFn/**", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const second = waiting.length === 1;
    await new Promise<void>((resolve) => waiting.push(resolve));
    await (second ? route.abort() : route.continue());
  });
  await scan(page, "Alice Early");
  await expect.poll(() => waiting.length).toBe(1);
  await page.waitForTimeout(REPEAT_SCAN_MS);
  await scan(page, "Alice Early");
  await expect.poll(() => waiting.length).toBe(2);

  waiting[0]();
  await expect(result(page)).toContainText("Standard");
  waiting[1]();
  await expect(page.getByText("offline — scanning against the downloaded list")).toBeVisible();
  await expect(result(page)).toContainText("already checked in");
});

test("the newest guest list is kept", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let lists = 0;
  let olderRead = false;
  let wifi = true;
  await page.route("**/_serverFn/**", async (route) => {
    if (!wifi) return route.abort();
    if (route.request().method() !== "GET" || ++lists > 1) return route.continue();
    const response = await route.fetch();
    olderRead = true;
    await held;
    await route.fulfill({ response });
  });
  await openDoor(page);
  await expect.poll(() => olderRead).toBe(true);

  wifi = false;
  await scan(page, "Bobby Late");
  await expect(result(page)).toContainText("Let them in");
  await setCheckedIn("Alice Early", new Date().toISOString());
  wifi = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByText("2/3")).toBeVisible();

  const older = page.waitForResponse((response) => response.request().method() === "GET");
  release();
  await (await older).finished();
  await page.waitForTimeout(500);
  wifi = false;
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("already checked in");
});
