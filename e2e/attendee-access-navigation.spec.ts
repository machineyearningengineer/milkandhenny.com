import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { waitForAppHydration } from "./support/hydration";

const databaseUrl = process.env.TEST_DATABASE_URL;

test("anonymous account navigation reaches sign in without an error boundary", async ({ page }) => {
  await page.goto("/");
  const accountLink = page.getByRole("link", { name: "account", exact: true });
  await expect
    .poll(() => accountLink.evaluate((element) => getComputedStyle(element).pointerEvents))
    .toBe("auto");
  expect(await accountLink.getAttribute("href")).toBe("/my");
  await accountLink.click();

  await expect(page).toHaveURL(/\/access\?returnTo=(%2F|%2f)my$/);
  await expect(page.getByRole("heading", { name: "sign in" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Your account" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "oops" })).toHaveCount(0);
});

test("an emailed access link requires deliberate confirmation before redemption", async ({
  page,
}) => {
  const pool = new Pool({ connectionString: databaseUrl });
  const suffix = Date.now().toString(36);
  const challengeId = `access_browser_${suffix}`;
  const token = `browser-token-${suffix}`;
  const email = `browser-${suffix}@example.com`;
  const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

  await pool.query(
    `insert into event_person_login_challenges
       (id,email,email_hash,token_hash,code_hash,purpose,return_to,expires_at)
     values ($1,$2,$3,$4,$5,'sign-in','/',now() + interval '15 minutes')`,
    [challengeId, email, sha256(email), sha256(token), sha256("unused-code")],
  );

  try {
    await page.goto(
      `/access/verify?returnTo=%2Fmy#challenge=${encodeURIComponent(challengeId)}&token=${encodeURIComponent(token)}`,
    );

    await expect(page.getByRole("heading", { name: "Sign in to Milk & Henny?" })).toBeVisible();
    const continueButton = page.getByRole("button", { name: "Sign in" });
    await expect(continueButton).toBeEnabled();
    await expect(page).toHaveURL(/\/access\/verify$/);
    await continueButton.click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { name: "sign in" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "account", exact: true })).toHaveAttribute(
      "href",
      "/my",
    );
    await page.goto("/my");
    await waitForAppHydration(page);
    await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();

    // Each line opens in place without asking the server, and Back undoes it.
    const calls: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/_serverFn/")) calls.push(request.url());
    });
    // The cords are for browsing: the way out of here is the logo.
    await expect(page.getByRole("link", { name: "account", exact: true })).toHaveCount(0);
    await page.getByRole("link", { name: "Name and email" }).click();
    await expect(page.getByRole("heading", { name: "Name and email" })).toBeFocused();
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
    await page.getByRole("link", { name: "Signing in" }).click();
    await page.getByRole("button", { name: "set up authenticator app" }).click();
    await expect(page.getByRole("heading", { name: "Authenticator app" })).toBeVisible();
    await page.getByRole("button", { name: "← signing in" }).click();
    await expect(page.getByRole("heading", { name: "Signing in" })).toBeVisible();
    await page.getByRole("button", { name: "← account" }).click();
    await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
    expect(calls).toEqual([]);
    // Opened straight from its address, Back goes to the account and not out of it.
    await page.goto("/my?show=you");
    await waitForAppHydration(page);
    await page.getByLabel("Your name").fill("Ada Bright");
    await page.getByRole("button", { name: "save" }).click();
    await expect(page.getByText("Saved.")).toBeVisible();
    await page.getByRole("button", { name: "← account" }).click();
    await expect(page.getByRole("heading", { name: "Hi, Ada." })).toBeVisible();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("heading", { name: "sign in" })).toBeVisible();
    await page.goto("/my");
    await expect(page.getByRole("heading", { name: "sign in" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Your account" })).toHaveCount(0);
  } finally {
    await pool.end();
  }
});

test("missing pages offer back and home recovery", async ({ page }) => {
  await page.goto("/");
  await page.goto("/this-page-does-not-exist");
  await waitForAppHydration(page);

  await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
  await expect(page.getByRole("button", { name: "go back" })).toBeVisible();
  await expect(page.getByRole("link", { name: "go home" })).toBeVisible();
  await page.getByRole("button", { name: "go back" }).click();
  await expect(page).toHaveURL(/\/$/);
});

test("an expired email link still knows where the guest was going", async ({ page }) => {
  const pool = new Pool({ connectionString: databaseUrl });
  const suffix = Date.now().toString(36);
  const challengeId = `access_expired_${suffix}`;
  const token = `expired-token-${suffix}`;
  const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
  try {
    await pool.query(
      `insert into event_person_login_challenges
         (id,email,email_hash,token_hash,code_hash,purpose,return_to,expires_at)
       values ($1,$2,$3,$4,$5,'sign-in','/action/example',now() - interval '1 minute')`,
      [challengeId, "expired@example.com", sha256("expired"), sha256(token), sha256("unused")],
    );
    await page.goto(`/access/verify#challenge=${challengeId}&token=${token}`);
    await expect(page.getByText("That sign-in link has expired.")).toBeVisible({ timeout: 15_000 });
    expect(new URL(page.url()).searchParams.get("returnTo")).toBe("/action/example");
  } finally {
    await pool.query("delete from event_person_login_challenges where id=$1", [challengeId]);
    await pool.end();
  }
});

test("admin sign-in returns to the page that asked for it", async ({ page }) => {
  await page.goto("/admin?view=operations&ticket=abc");
  await expect(page.locator('input[name="next"]')).toHaveValue("/admin?view=operations&ticket=abc");
  await page.getByLabel("admin password").fill("not-the-password");
  await page.getByRole("button", { name: "unlock" }).click();
  await expect(page.getByText("That admin password was not accepted.")).toBeVisible();
  await expect(page.locator('input[name="next"]')).toHaveValue("/admin?view=operations&ticket=abc");
});
