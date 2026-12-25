import { randomUUID } from "node:crypto";
import { expect, test, type Page, type Route } from "@playwright/test";
import { Pool } from "pg";
import sharp from "sharp";
import { waitForAppHydration } from "./support/multiplayer";

async function openAsAdmin(page: Page, url: string) {
  await page.goto("/admin");
  await waitForAppHydration(page);
  const password = page.getByLabel("admin password", { exact: true });
  if (await password.isVisible()) {
    await password.fill("playwright-admin-password");
    await page.getByRole("button", { name: "unlock", exact: true }).click();
    await waitForAppHydration(page);
  }
  await page.goto(url);
  await waitForAppHydration(page);
}

async function photos(count: number) {
  return Promise.all(
    Array.from({ length: count }, async (_, index) => ({
      name: `made-up-${String(index + 1).padStart(2, "0")}.jpg`,
      // Declared as GIF to skip the browser's image worker: the first time a cold dev server
      // loads that worker, it reloads the page.
      mimeType: "image/gif",
      buffer: await sharp({
        create: { width: 90, height: 60, channels: 3, background: { r: 20 * index, g: 80, b: 90 } },
      })
        .jpeg()
        .toBuffer(),
    })),
  );
}

async function withAlbum(
  status: "draft" | "published",
  run: (slug: string, database: Pool) => Promise<void>,
) {
  const database = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const slug = `upload-groups-${randomUUID().slice(0, 8)}`;
  try {
    await database.query(
      `insert into gallery_albums (slug,title,album_date,status,updated_at)
       values ($1,'Upload groups','2099-09-27','draft',now())`,
      [slug],
    );
    if (status === "published") {
      await database.query(
        `insert into gallery_album_photos
           (album_slug,photo_id,position,width,height,version,widths,placeholder)
         values ($1,'earlier',0,480,320,'v1','{480}','{"color":"#5b4636"}')`,
        [slug],
      );
      await database.query(
        "update gallery_albums set status='published', cover_photo_id='earlier' where slug=$1",
        [slug],
      );
    }
    await run(slug, database);
  } finally {
    await database.query("delete from gallery_albums where slug=$1", [slug]);
    await database.end();
  }
}

/** Answers each save request in turn: let it through, refuse it, or save it but lose the reply. */
async function interceptSaves(page: Page, plan: Array<"save" | "refuse" | "lose reply">) {
  const sizes: number[] = [];
  await page.route("**/api/admin/albums/*/upload/finalize", async (route) => {
    const step = plan[sizes.length] ?? "save";
    sizes.push((route.request().postDataJSON() as { files: unknown[] }).files.length);
    if (step === "refuse") {
      await route.fulfill({ status: 503, json: { error: "Storage is busy" } });
    } else if (step === "lose reply") {
      await route.fetch();
      await route.abort("connectionreset");
    } else {
      await route.continue();
    }
  });
  return sizes;
}

async function savedPhotoCount(database: Pool, slug: string) {
  const { rows } = await database.query<{ count: number }>(
    "select count(*)::int as count from gallery_album_photos where album_slug=$1 and photo_id<>'earlier'",
    [slug],
  );
  return rows[0]!.count;
}

test("album photos are saved five at a time and a failed group can be tried again", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await withAlbum("published", async (slug, database) => {
    const sizes = await interceptSaves(page, ["save", "refuse"]);
    await openAsAdmin(page, "/admin?view=content");
    const manager = page.locator("#album-manager");
    await manager
      .getByRole("button", { name: /Upload groups/ })
      .first()
      .click();
    await manager.locator('input[type="file"]').setInputFiles(await photos(12));

    const alert = manager.getByRole("alert").filter({ hasText: "Added 5 of 12 photos" });
    await expect(alert).toBeVisible({ timeout: 45_000 });
    await expect(alert).toContainText("made-up-06.jpg");
    await expect(alert).toContainText("Reason: Storage is busy.");
    await expect(alert).toContainText("This album is now a draft.");
    expect(await savedPhotoCount(database, slug)).toBe(5);

    await manager.getByRole("button", { name: "try again", exact: true }).click();
    await expect(manager.getByText("Added 12 photos.", { exact: false })).toBeVisible({
      timeout: 45_000,
    });
    expect(sizes).toEqual([5, 5, 5, 2]);
    expect(await savedPhotoCount(database, slug)).toBe(12);
  });
});

test("a group saved without a reply can be skipped so the rest still upload", async ({ page }) => {
  test.setTimeout(90_000);
  await withAlbum("draft", async (slug, database) => {
    await interceptSaves(page, ["save", "lose reply"]);
    await openAsAdmin(page, "/admin?view=content");
    const manager = page.locator("#album-manager");
    await manager
      .getByRole("button", { name: /Upload groups/ })
      .first()
      .click();
    await manager.locator('input[type="file"]').setInputFiles(await photos(12));

    await expect(manager.getByRole("alert")).toContainText("Added 5 of 12 photos", {
      timeout: 45_000,
    });
    await manager.getByRole("button", { name: "try again", exact: true }).click();
    await expect(manager.getByRole("alert")).toContainText("already exists", { timeout: 45_000 });
    await manager.getByRole("button", { name: "skip these and continue", exact: true }).click();
    await expect(manager.getByText("Added 7 of 12 photos.", { exact: false })).toBeVisible({
      timeout: 45_000,
    });
    expect(await savedPhotoCount(database, slug)).toBe(12);
  });
});

for (const [step, title, saved] of [
  ["lose reply", "a lost reply to the first group still says the album became a draft", 3],
  ["refuse", "a refused first group does not say the album became a draft", 0],
] as const) {
  test(title, async ({ page }) => {
    test.setTimeout(90_000);
    await withAlbum("published", async (slug, database) => {
      await interceptSaves(page, [step]);
      await openAsAdmin(page, "/admin?view=content");
      const manager = page.locator("#album-manager");
      await manager
        .getByRole("button", { name: /Upload groups/ })
        .first()
        .click();
      await manager.locator('input[type="file"]').setInputFiles(await photos(3));

      const alert = manager.getByRole("alert");
      await expect(alert).toContainText("Added 0 of 3 photos", { timeout: 45_000 });
      expect(await savedPhotoCount(database, slug)).toBe(saved);
      const notice = expect(alert);
      await (saved ? notice : notice.not).toContainText("This album is now a draft.");
    });
  });
}

const storageHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Expose-Headers": "ETag",
  ETag: '"part-etag"',
};
const textFiles = ["first.txt", "second.txt"].map((name) => ({
  name,
  mimeType: "text/plain",
  buffer: Buffer.from(`made-up ${name}`),
}));

interface TransferRequestFile {
  name: string;
  multipart?: { uploadId: string; parts: unknown[] };
}

/** A stand-in for the transfer API and storage. `store` answers each file PUT. */
async function mockTransfer(page: Page, store: (name: string, route: Route) => Promise<void>) {
  const calls: { path: string; files: TransferRequestFile[] }[] = [];
  const stored = new Set<string>();
  const plan = (name: string) => ({
    name,
    mediaId: `media-${name}`,
    contentType: "text/plain",
    ...(name === "first.txt"
      ? {
          multipart: {
            uploadId: "upload-1",
            partSize: 1024,
            parts: [{ partNumber: 1, url: `https://storage.example/${name}` }],
          },
        }
      : { primaryUrl: `https://storage.example/${name}` }),
  });
  await page.route("https://storage.example/**", async (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    await store(name, route);
  });
  await page.route("**/api/upload/transfer/*", async (route) => {
    const path = new URL(route.request().url()).pathname.split("/").pop()!;
    const body = route.request().postDataJSON() as { files?: TransferRequestFile[] };
    const files = body.files ?? [];
    calls.push({ path, files });
    if (path === "presign") {
      await route.fulfill({
        json: {
          transferId: "velvet-moon-candle",
          deleteToken: "made-up-token",
          expiresSeconds: 604_800,
          urls: files.map((file) => plan(file.name)),
        },
      });
    } else if (path === "resume") {
      for (const file of files) if (file.multipart) stored.add(file.name);
      const missing = files.filter((file) => !stored.has(file.name));
      await route.fulfill({
        json: {
          status: "ready",
          urls: missing.map((file) => plan(file.name)),
          uploadedNames: [...stored],
        },
      });
    } else if (path === "abandon") {
      await route.fulfill({ json: { success: true } });
    } else {
      await route.fulfill({ status: 400, json: { error: "Stopped by the test" } });
    }
  });
  return calls;
}

test("pausing a transfer before any file finishes keeps it ready to continue", async ({ page }) => {
  test.setTimeout(60_000);
  let online = false;
  let sending = 0;
  const calls = await mockTransfer(page, async (_name, route) => {
    sending += 1;
    // Left unanswered at first, like a slow connection.
    if (online) await route.fulfill({ status: 200, headers: storageHeaders });
  });
  await openAsAdmin(page, "/upload");
  await page.locator('input[type="file"]').first().setInputFiles(textFiles);
  await page.getByRole("button", { name: /^upload 2 files/i }).click();
  await expect.poll(() => sending).toBe(2);
  await page.getByRole("button", { name: "pause upload" }).click();

  const resume = page.getByRole("button", { name: "continue upload", exact: true });
  await expect(resume).toBeVisible();
  expect(calls.map((call) => call.path)).not.toContain("abandon");

  online = true;
  await resume.click();
  await expect.poll(() => calls.map((call) => call.path)).toContain("finalize");
  expect(calls.filter((call) => call.path === "presign")).toHaveLength(1);
  expect(calls.find((call) => call.path === "finalize")!.files.map((file) => file.name)).toEqual([
    "first.txt",
    "second.txt",
  ]);
});

test("a finished large file is not sent again after the page reloads", async ({ page }) => {
  test.setTimeout(60_000);
  const sent: string[] = [];
  const calls = await mockTransfer(page, async (name, route) => {
    sent.push(name);
    if (name === "first.txt") await route.fulfill({ status: 200, headers: storageHeaders });
  });
  await openAsAdmin(page, "/upload");
  await page.locator('input[type="file"]').first().setInputFiles(textFiles);
  await page.getByRole("button", { name: /^upload 2 files/i }).click();
  await expect(page.getByText("uploading 17 b / 35 b", { exact: true })).toBeVisible();
  // Progress reaches the page just before the finished file is recorded in this tab.
  await expect
    .poll(() =>
      page.evaluate(() => sessionStorage.getItem("mah:transfer-upload-recovery:v1") ?? ""),
    )
    .toContain("part-etag");
  await page.reload();

  await expect(page.getByText(/1 of 2 files complete/)).toBeVisible();
  expect(calls.find((call) => call.path === "resume")!.files[0]).toMatchObject({
    name: "first.txt",
    multipart: { uploadId: "upload-1", parts: [{ partNumber: 1 }] },
  });
  expect(sent.filter((name) => name === "first.txt")).toHaveLength(1);
});
