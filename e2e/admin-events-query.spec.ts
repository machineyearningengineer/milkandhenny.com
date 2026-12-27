import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { waitForAppHydration } from "./support/hydration";

test("an event opens on its guests, and its tabs open in place", async ({ page }) => {
  test.setTimeout(120_000);
  const database = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const slug = `query-ticket-tool-${randomUUID().slice(0, 8)}`;
  try {
    await database.query(
      `insert into events(slug,title,status,starts_at,timezone,waitlist_enabled)
       values ($1,'Invitation query event','draft',now() + interval '7 days','Europe/London',true)`,
      [slug],
    );
    await database.query(
      "insert into guest_requests(event_slug,requested_by,name,status) values ($1,'QA scanner','Query guest request','pending')",
      [slug],
    );
    await page.goto("/admin?view=events&eventWorkspace=events");
    await waitForAppHydration(page);
    const password = page.getByLabel("admin password", { exact: true });
    if (await password.isVisible()) {
      await password.fill("playwright-admin-password");
      await page.getByRole("button", { name: "unlock", exact: true }).click();
      await waitForAppHydration(page);
    }
    await page.goto(`/admin?view=events&eventWorkspace=events&event=${slug}`);
    await waitForAppHydration(page);
    const direct = await page.request.get(`/admin?view=events&eventWorkspace=events&event=${slug}`);
    expect(direct.ok()).toBe(true);
    const html = await direct.text();
    expect(html).toContain("Invitation query event");
    expect(html).toContain("0 coming");
    const tools = page.getByRole("navigation", { name: "Invitation query event tools" });
    await expect(tools.getByRole("button", { name: "guests", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(page.getByText("Query guest request")).toBeVisible();
    await expect(page.getByText("Failed to load ticket invitations")).toHaveCount(0);

    await page.getByRole("searchbox", { name: "Find a guest" }).fill("Nobody Yet");
    await page.getByRole("button", { name: "add them", exact: true }).click();
    await expect(page.getByLabel("name", { exact: true })).toHaveValue("Nobody Yet");

    await page.getByText("waitlist", { exact: true }).click();
    await expect(page.getByText("nobody has joined this waitlist yet")).toBeVisible();

    await tools.getByRole("button", { name: "door", exact: true }).click();
    await expect(page.getByRole("button", { name: "send invite", exact: true })).toBeVisible();
    await expect(page).toHaveURL(/tab=door/);
    await page.goBack();
    await expect(page.getByRole("searchbox", { name: "Find a guest" })).toBeVisible();
  } finally {
    await database.query("delete from guest_requests where event_slug=$1", [slug]);
    await database.query("delete from events where slug=$1", [slug]);
    await database.end();
  }
});
