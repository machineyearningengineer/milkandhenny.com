import type { Page } from "@playwright/test";

export async function waitForAppHydration(page: Page) {
  await page.locator("html[data-app-hydrated]").waitFor({ state: "attached" });
}
