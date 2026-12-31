import { randomBytes } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";
import { waitForAppHydration } from "./support/hydration";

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

/** The practice opens by itself on a phone that has never been here. */
async function openDoor(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("mah:scanner-practice:v1:door", "1");
    localStorage.setItem("mah:scanner-practice:v1:checkpoint", "1");
  });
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
  const finder = page.getByLabel("Guest name or ticket code");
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
    const shift = JSON.parse(localStorage.getItem(`mah:door-shift:v1:${slug}`) ?? "{}");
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
  await expect(result(page)).toContainText(/^checked in/);
  const at = await checkedInAt("Alice Early");
  expect(at).not.toBeNull();

  await context.setOffline(true);
  await page.waitForTimeout(REPEAT_SCAN_MS);
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("already checked in");
  await expect(result(page)).toContainText("Came in at");

  await scan(page, "Bobby Late");
  await expect(result(page)).toContainText("Let them in");
  await context.setOffline(false);
  // The first send after a signal returns can fail, and or hang; it is given up on and tried again.
  await expect.poll(() => checkedInAt("Bobby Late"), { timeout: 18_000 }).not.toBeNull();
  expect(await checkedInAt("Alice Early")).toEqual(at);
});

test("a guest checked in on another phone shows as inside", async ({ page }) => {
  await openDoorWithList(page);
  await expect(page.getByText("0/3")).toBeVisible();
  const at = new Date(Date.now() - 20 * 60_000);
  await setCheckedIn("Alice Early", at.toISOString());
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText(`Came in at ${await clock(page, at)}`);

  await failWifi(page);
  await page.waitForTimeout(REPEAT_SCAN_MS);
  await scan(page, "Alice Early");
  await expect(page.getByText("No signal. Keep going")).toBeVisible();
  await expect(result(page)).toContainText("already checked in");
  await expect(result(page)).toContainText(`Came in at ${await clock(page, at)}`);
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
  await expect(result(page)).toContainText(/^checked in/);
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
  await expect(result(page)).toContainText(/^checked in/);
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
  await expect(result(page)).toContainText("sends itself later");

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
    const finder = page.getByLabel("Guest name or ticket code");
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
  await expect(result(page)).toContainText(/^checked in/);
  waiting[1]();
  await expect(page.getByText("No signal. Keep going")).toBeVisible();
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

/** Bobby answered for themselves, so only Alice's invitation says they came together. */
async function aliceBringsBobby() {
  await database.query("update tickets set email='bobby@example.com' where id=$1", [
    tickets["Bobby Late"],
  ]);
  await database.query(
    "insert into invitation_plus_ones (ticket_id,guest_name,guest_email) values ($1,'Bobby','bobby@example.com')",
    [tickets["Alice Early"]],
  );
}

test("a scan lets in one person and shows who came with them", async ({ page }) => {
  await aliceBringsBobby();
  await openDoorWithList(page);
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("checked in");
  const party = page.getByRole("list", { name: "Their +1" });
  await expect(party).toContainText("Bobby Late");
  expect(await checkedInAt("Bobby Late")).toBeNull();

  await party.getByRole("button", { name: "let in too" }).click();
  await expect(party).toContainText("inside ✓");
  // The card stays Alice's, so nothing moves under the next tap.
  await expect(result(page)).toContainText("Alice Early");
  expect(await checkedInAt("Bobby Late")).not.toBeNull();
  expect(await checkedInAt("Cara Solo")).toBeNull();

  await page.getByLabel("Guest name or ticket code").fill("bobby");
  await expect(page.getByLabel("Matching guests")).toContainText("with Alice Early");
});

test("the name shows at once, and slow wifi never holds up the door", async ({ page }) => {
  await openDoorWithList(page);
  await page.route("**/_serverFn/**", () => {});
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("Alice Early", { timeout: 500 });
  await expect(result(page)).toContainText("Let them in", { timeout: 5_000 });
  // Now it knows the wifi is bad, the next guest waits less.
  await scan(page, "Bobby Late");
  await expect(result(page)).toContainText("Bobby Late", { timeout: 500 });
  await expect(result(page)).toContainText("Let them in", { timeout: 2_000 });
  await page.unroute("**/_serverFn/**");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => checkedInAt("Bobby Late")).not.toBeNull();
  await expect.poll(() => checkedInAt("Alice Early")).not.toBeNull();
});

test("a code held up to the camera counts once, and a quiet camera rests", async ({ page }) => {
  // A pretend camera and reader: what is in the picture is whatever the test says.
  await page.addInitScript(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    // Without a change to draw there is never a frame, and the picture never starts.
    const ink = canvas.getContext("2d")!;
    setInterval(() => {
      ink.fillStyle = `hsl(${(performance.now() / 20) % 360} 30% 40%)`;
      ink.fillRect(0, 0, 64, 64);
    }, 50);
    const state = { shown: "", streams: [] as MediaStream[] };
    Object.assign(window, {
      door: state,
      BarcodeDetector: class {
        detect = async () => (state.shown ? [{ rawValue: state.shown }] : []);
      },
    });
    navigator.mediaDevices.getUserMedia = async () => {
      const stream = canvas.captureStream(5);
      state.streams.push(stream);
      return stream;
    };
  });
  const show = (code: string) =>
    page.evaluate((value) => {
      (window as unknown as { door: { shown: string } }).door.shown = value;
    }, code);
  const filming = () =>
    page.evaluate(() =>
      (window as unknown as { door: { streams: MediaStream[] } }).door.streams.some((stream) =>
        stream.getTracks().some((track) => track.readyState === "live"),
      ),
    );

  await openDoorWithList(page);
  expect(await filming()).toBe(false);
  await page.getByRole("button", { name: "tap to scan" }).click();
  await expect(page.getByText("Point at their code.")).toBeVisible();
  expect(await filming()).toBe(true);
  await show(tickets["Alice Early"]);
  await expect(result(page)).toContainText("checked in");
  // Longer than the old two and a half seconds, after which this turned into "already checked in".
  await page.waitForTimeout(4_000);
  await expect(result(page)).not.toContainText("already");
  await show("");
  await page.waitForTimeout(1_700);
  await show(tickets["Alice Early"]);
  await expect(result(page)).toContainText("already checked in");
  await show("");

  await page.getByRole("button", { name: "rest camera" }).click();
  await expect(page.getByText("Camera's off, saving battery.")).toBeVisible();
  expect(await filming()).toBe(false);
});

test("an answer clears itself, unless somebody is still outside", async ({ page }) => {
  await aliceBringsBobby();
  await openDoorWithList(page);
  await scan(page, "Cara Solo");
  await expect(result(page)).toContainText("checked in");
  await expect(result(page)).toHaveCount(0, { timeout: 10_000 });

  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("let in too");
  await page.waitForTimeout(8_500);
  await expect(result(page)).toContainText("let in too");
});

test("the guest list sits under the search, and a new name goes in the same box", async ({
  page,
}) => {
  await setCheckedIn("Cara Solo", new Date().toISOString());
  await openDoorWithList(page);
  const list = page.getByLabel("Guest list");
  await expect(list.getByRole("listitem")).toHaveText([
    /Alice Early/,
    /Bobby Late/,
    /Cara Solo.*✓/,
  ]);
  await list.getByRole("button", { name: /Bobby Late/ }).click();
  await expect(result(page)).toContainText("checked in");

  await page.getByRole("button", { name: "add a guest" }).click();
  const name = page.getByLabel("New guest's name");
  await expect(name).toBeFocused();
  await name.fill("Dele New");
  await page.getByRole("button", { name: "ask", exact: true }).click();
  await expect(page.getByText("Dele New")).toBeVisible();
  await expect(page.getByLabel("Guest name or ticket code")).toHaveValue("");
});

test("a check-in kept on the phone is sent again without waiting for a new signal", async ({
  page,
}) => {
  await openDoorWithList(page);
  await failWifi(page);
  await scan(page, "Cara Solo");
  await expect(result(page)).toContainText("Let them in");
  expect(await checkedInAt("Cara Solo")).toBeNull();
  await page.unroute("**/_serverFn/**");
  await expect.poll(() => checkedInAt("Cara Solo"), { timeout: 8_000 }).not.toBeNull();
});

test("a wrong tap can be taken back", async ({ page }) => {
  await aliceBringsBobby();
  await openDoorWithList(page);
  await page.getByLabel("Guest name or ticket code").fill("alice");
  await page.getByRole("button", { name: /Alice Early/ }).click();
  await page.getByRole("button", { name: "let in too" }).click();
  await expect(page.getByText("2/3 inside")).toBeVisible();

  await page.getByRole("list", { name: "Their +1" }).getByRole("button", { name: "undo" }).click();
  await expect(page.getByText("1/3 inside")).toBeVisible();
  expect(await checkedInAt("Bobby Late")).toBeNull();
  expect(await checkedInAt("Alice Early")).not.toBeNull();

  await result(page).getByRole("button", { name: "undo" }).click();
  await expect(page.getByText("0/3 inside")).toBeVisible();
  await expect(result(page)).toHaveCount(0);
  expect(await checkedInAt("Alice Early")).toBeNull();

  await failWifi(page);
  await scan(page, "Cara Solo");
  await expect(result(page)).toContainText("Let them in");
  await result(page).getByRole("button", { name: "undo" }).click();
  await expect(page.getByText("0/3 inside")).toBeVisible();
  expect(await waitingGuests(page)).toEqual([]);
});

test("a +1's ticket shows who invited them", async ({ page }) => {
  await aliceBringsBobby();
  await openDoorWithList(page);
  await scan(page, "Bobby Late");
  await expect(result(page)).toContainText(/^checked in/);
  const party = page.getByRole("list", { name: "Came with" });
  await expect(party.getByRole("listitem")).toHaveText([/Alice Early.*invited them.*let in too/]);
  expect(await checkedInAt("Alice Early")).toBeNull();
});

test("several +1s come in together with one tap", async ({ page }) => {
  await aliceBringsBobby();
  await database.query("update tickets set email='cara@example.com' where id=$1", [
    tickets["Cara Solo"],
  ]);
  await database.query(
    "insert into invitation_plus_ones (ticket_id,guest_name,guest_email) values ($1,'Cara','cara@example.com')",
    [tickets["Alice Early"]],
  );
  await openDoorWithList(page);
  await scan(page, "Alice Early");
  await page.getByRole("button", { name: "let them all in" }).click();
  await expect(page.getByText("3/3 inside")).toBeVisible();
  expect(await checkedInAt("Bobby Late")).not.toBeNull();
  expect(await checkedInAt("Cara Solo")).not.toBeNull();
});

test("two guests with one name are told apart by their code", async ({ page }) => {
  await database.query("update tickets set holder_name='Alice Early' where id=$1", [
    tickets["Bobby Late"],
  ]);
  await openDoorWithList(page);
  const code = tickets["Bobby Late"].slice(0, 4);
  await page.getByLabel("Guest name or ticket code").fill("alice");
  const matches = page.getByLabel("Matching guests").getByRole("listitem");
  await expect(matches).toHaveCount(2);
  await expect(matches.filter({ hasText: `code ${code}` })).toHaveCount(1);
  await page.getByLabel("Guest name or ticket code").fill(code.toLowerCase());
  await expect(matches).toHaveCount(1);
});

test("a new helper practises first, and nobody real is let in", async ({ page }) => {
  await page.goto(scannerPath);
  await waitForAppHydration(page);
  const next = page.getByRole("button", { name: "next" });

  await expect(page.getByRole("heading", { name: "Scan a code" })).toBeVisible();
  await page.getByRole("button", { name: "tap to scan" }).click();
  await expect(result(page)).toContainText("checked in");
  await next.click();
  await page.getByRole("button", { name: "let in too" }).click();
  await expect(result(page)).toContainText("inside ✓");
  await next.click();
  await page.getByLabel("Guest name or ticket code").fill("tun");
  await page.getByRole("button", { name: /Tunde Bello/ }).click();
  await next.click();
  await page.getByRole("button", { name: "tap to scan" }).click();
  await expect(result(page)).toContainText("already checked in");
  await next.click();
  await page.getByRole("button", { name: "undo" }).click();
  await next.click();
  await page.getByRole("button", { name: "start scanning" }).click();
  await expect(page.getByText("0/3 inside")).toBeVisible();

  // Once is enough, but it can be had again, and left at any point.
  await page.reload();
  await waitForAppHydration(page);
  await expect(page.getByText("0/3 inside")).toBeVisible();
  await page.getByRole("button", { name: "How this works" }).click();
  await expect(page.getByText("1 of 5")).toBeVisible();
  await page.getByRole("button", { name: "exit" }).click();
  await expect(page.getByText("0/3 inside")).toBeVisible();
});

test("a send that hangs is given up on and tried again", async ({ page }) => {
  await openDoorWithList(page);
  await failWifi(page);
  await scan(page, "Cara Solo");
  await expect(result(page)).toContainText("Let them in");
  await page.unroute("**/_serverFn/**");
  let hung = false;
  await page.route("**/_serverFn/**", async (route) => {
    if (hung) return route.continue();
    hung = true;
  });
  await expect.poll(() => checkedInAt("Cara Solo"), { timeout: 20_000 }).not.toBeNull();
  expect(hung).toBe(true);
});

test("a hung request never freezes the scanner", async ({ page }) => {
  await openDoorWithList(page);
  await page.route("**/_serverFn/**", () => {});
  await page.getByRole("button", { name: "add a guest" }).click();
  await page.getByLabel("New guest's name").fill("Dele New");
  await page.getByRole("button", { name: "ask", exact: true }).click();
  await expect(page.getByText("No signal. Try again in a moment.")).toBeVisible({ timeout: 8_000 });
  await page.getByLabel("New guest's name").fill("");
  await page.getByRole("button", { name: "stop adding" }).click();
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("Let them in");
});

async function allowCheckIn(enabled: boolean) {
  await database.query(
    "update scanner_links set permissions=jsonb_build_object('checkIn',$2::boolean) where event_slug=$1",
    [eventSlug, enabled],
  );
}

test("a view-only door link can search and see +1s offline without starting a shift", async ({
  page,
  context,
}) => {
  await aliceBringsBobby();
  await allowCheckIn(false);
  const response = await page.goto(scannerPath, { waitUntil: "domcontentloaded" });
  await waitForAppHydration(page);
  const html = await response!.text();
  expect(html).not.toContain("bobby@example.com");
  expect(html).not.toContain(tickets["Alice Early"]);
  await expect(page.getByText("Guest list · view only")).toBeVisible();
  await expect(page.getByText("0/3 inside")).toBeVisible();
  await expect(page.getByText("Standard · +1 with Alice Early")).toBeVisible();
  await expect(page.locator("main button:not([aria-pressed]), video")).toHaveCount(0);
  await page.getByRole("listitem").filter({ hasText: "Cara Solo" }).click();
  await context.setOffline(true);
  const search = page.getByLabel("Guest name", { exact: true });
  await search.fill("Cara");
  await search.press("Enter");
  await expect(page.getByRole("listitem")).toHaveCount(1);
  await page.getByRole("listitem").filter({ hasText: "Cara Solo" }).click();
  expect(await waitingGuests(page)).toEqual([]);
  expect(await checkedInAt("Cara Solo")).toBeNull();
  await allowCheckIn(true);
  await context.setOffline(false);
  await openDoor(page);
  await scan(page, "Cara Solo");
  await expect(result(page)).toContainText("checked in");
});

test("a venue can distinguish pending names, unanswered invitations and arrivals", async ({
  page,
}) => {
  await allowCheckIn(false);
  await setCheckedIn("Alice Early", new Date().toISOString());
  await database.query(
    `insert into invitation_requests (event_slug,email,name,design,signature,status)
     values ($1,'dani@example.com','Dani Rose','cloth','{}','waiting'),
            ($1,'eli@example.com','Declined Eli','cloth','{}','out')`,
    [eventSlug],
  );
  await database.query(
    `insert into invitation_plus_ones(ticket_id,guest_name,guest_email,relation)
     values ($1,'Dani','dani@example.com','private relation'),
            ($1,'Unanswered Uma','uma@example.com',null),
            ($2,'Uma','uma@example.com',null)`,
    [tickets["Alice Early"], tickets["Cara Solo"]],
  );
  const response = await page.goto(scannerPath, { waitUntil: "domcontentloaded" });
  await waitForAppHydration(page);
  const html = await response!.text();
  for (const hidden of ["dani@example.com", "Declined Eli", "Unanswered Uma", "private relation"])
    expect(html).not.toContain(hidden);
  await expect(page.getByText("Potential attendance").locator("..")).toHaveText(
    "Potential attendance5",
  );
  await page.getByRole("button", { name: "1 Pending approval" }).click();
  await expect(page.getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("listitem")).toContainText("Dani Rose");
  await expect(page.getByRole("listitem")).toContainText("+1 with Alice Early");
  await page.getByLabel("Guest name", { exact: true }).fill("Cara");
  await expect(page.getByText("No guests found.")).toBeVisible();
  await page.getByLabel("Guest name", { exact: true }).clear();
  await page.getByRole("button", { name: "1 Inside" }).click();
  await expect(page.getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("listitem")).toContainText("Alice Early");
  await page.getByRole("button", { name: "3 Confirmed" }).click();
  await expect(page.getByRole("listitem")).toHaveCount(3);
});

test("a stale scanner cannot undo or redeem after the link becomes view only", async ({ page }) => {
  await openDoorWithList(page);
  await scan(page, "Cara Solo");
  await expect(result(page)).toContainText("checked in");
  await allowCheckIn(false);
  await result(page).getByRole("button", { name: "undo" }).click();
  await expect(result(page)).toContainText("Couldn't undo");
  expect(await checkedInAt("Cara Solo")).not.toBeNull();
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("Link no longer active");
  expect(await checkedInAt("Alice Early")).toBeNull();
});

test("an offline scan cannot replay after the link becomes view only", async ({ page }) => {
  await openDoorWithList(page);
  await failWifi(page);
  await scan(page, "Cara Solo");
  await expect(result(page)).toContainText("Let them in");
  await allowCheckIn(false);
  await page.unroute("**/_serverFn/**");
  await expect(page.getByText(/This link has been turned off/)).toBeVisible({ timeout: 15000 });
  expect(await checkedInAt("Cara Solo")).toBeNull();
});

test("an open guest list picks up permission changes and revocation", async ({ page }) => {
  await allowCheckIn(false);
  await page.clock.install();
  await openDoorWithList(page);
  await expect(page.getByText("Guest list · view only")).toBeVisible();
  await allowCheckIn(true);
  await page.clock.fastForward(65000);
  await expect(page.getByLabel("Guest name or ticket code")).toBeVisible();
  await allowCheckIn(false);
  await page.clock.fastForward(65000);
  await expect(page.getByText("Guest list · view only")).toBeVisible();
  await database.query("update scanner_links set revoked_at=now() where event_slug=$1", [
    eventSlug,
  ]);
  await page.clock.fastForward(65000);
  await expect(page.getByText("This link isn't active")).toBeVisible();
});

test("a scheduled security link hides names until its shift and only checks in", async ({
  page,
}) => {
  await database.query(
    `update scanner_links set starts_at=now()+interval '1 day', permissions='{"requestGuests":false}' where event_slug=$1`,
    [eventSlug],
  );
  const response = await page.goto(scannerPath, { waitUntil: "domcontentloaded" });
  await waitForAppHydration(page);
  await expect(page.getByText("Your shift hasn’t started yet")).toBeVisible();
  expect(await response!.text()).not.toContain("Alice Early");
  await database.query(
    "update scanner_links set starts_at=now()-interval '1 minute' where event_slug=$1",
    [eventSlug],
  );
  await openDoorWithList(page);
  await expect(page.getByRole("button", { name: "add a guest" })).toHaveCount(0);
  await scan(page, "Alice Early");
  await expect(result(page)).toContainText("checked in");
});
