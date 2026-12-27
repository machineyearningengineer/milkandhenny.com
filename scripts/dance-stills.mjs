/* The pictures a guest's own page shows while its dancing loads: each design's first frame, so one fades into the
   other without a jump. Also the room the player reflects. Run it again, and raise the version, after changing how
   any of them looks or where it starts.

   pnpm dev, then: node scripts/dance-stills.mjs http://localhost:3000 */
import { chromium } from "@playwright/test";
import sharp from "sharp";

const base = process.argv[2] ?? "http://localhost:3000";
const out = new URL("../public/invitation/", import.meta.url).pathname;
// Past a certain width only the height sets their size. A phone is narrower than that, so it has its own.
// The film fills the page. The others stand in the top 43% of it, as in you.css.
const SHOTS = ["player", "ring", "cloth", "letter"].flatMap((design) => [
  [design, 600, 400, 2, "wide"],
  [design, 390, 363, 2, "tall"],
]);
SHOTS.push(["film", 1800, 900, 1, "wide"], ["film", 530, 900, 1, "tall"]);

const browser = await chromium.launch({
  channel: "chrome",
  args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"],
});
for (const [design, width, height, deviceScaleFactor, shape] of SHOTS) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor });
  // Held on its first frame for good.
  await page.route("**/invitation/live.js*", async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(/const HOLD = \d+/, "const HOLD = 1e9");
    if (!body.includes("HOLD = 1e9")) throw new Error("live.js no longer has a HOLD to change");
    await route.fulfill({ response, body });
  });
  await page.goto(`${base}/shiny-shokoto/dance?design=${design}`);
  await page.waitForTimeout(2000);
  if (design === "player") {
    const room = await page.evaluate(() => window.makeEnv().toDataURL("image/png"));
    await sharp(Buffer.from(room.split(",")[1], "base64"))
      .webp({ lossless: true, effort: 6 })
      .toFile(`${out}player-room-v1.webp`);
  }
  const shot = await page.screenshot({ omitBackground: true });
  await sharp(shot)
    .webp({ quality: 78, alphaQuality: 90, effort: 6 })
    .toFile(`${out}dance-${design}-${shape}-v1.webp`);
  await page.close();
}
await browser.close();
