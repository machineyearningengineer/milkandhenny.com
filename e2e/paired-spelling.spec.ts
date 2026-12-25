import { devices, expect, test, type Browser, type Page, type TestInfo } from "@playwright/test";
import {
  closeGameSurfaces,
  openIsolatedGameSurface,
  waitForAppHydration,
} from "./support/multiplayer";

test.use({ actionTimeout: 15_000 });

/** Opens a Spelling Bee player with a silent, untimed round and a judge already connected to it. */
async function openPairedSpellingBee(
  browser: Browser,
  testInfo: TestInfo,
  { slowJudgeRead = false, safetySync = true } = {},
) {
  const surfaces = await Promise.all(
    ["Player", "Judge"].map((role) =>
      openIsolatedGameSurface({
        browser,
        baseURL: String(testInfo.project.use.baseURL),
        role,
        contextOptions: { ...devices["Pixel 7"], reducedMotion: "reduce", serviceWorkers: "block" },
      }),
    ),
  );
  const [player, judge] = surfaces;
  // This journey deliberately models a device with no native speech engine or motion controls.
  await player.context.addInitScript(() => {
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        getVoices: () => [],
        addEventListener: () => {},
        removeEventListener: () => {},
        cancel: () => {},
      },
    });
    localStorage.setItem(
      "things:spelling-bee:v1:preferences",
      JSON.stringify({
        tiltEnabled: false,
        positionLock: false,
        voiceURI: "",
        timerSeconds: 0,
        roundTotal: 5,
        autoSpeak: false,
        soundEnabled: false,
      }),
    );
  });
  if (!safetySync)
    for (const { context } of surfaces)
      await context.addInitScript(() => {
        // The 12 second safety sync would sometimes hide a missing hint or retry.
        const setTimeoutOriginal = window.setTimeout.bind(window);
        window.setTimeout = ((handler: TimerHandler, ms?: number) =>
          setTimeoutOriginal(handler, ms === 12_000 ? 600_000 : ms)) as typeof window.setTimeout;
      });
  try {
    await player.page.goto("/things/spelling-bee");
    await waitForAppHydration(player.page);
    await player.page.getByRole("button", { name: "play together", exact: true }).click();
    const invite = player.page.getByRole("link", { name: "open judge view", exact: true });
    await expect(invite).toHaveAttribute("href", /\/things\/judge\//);
    if (slowJudgeRead) {
      // Hold the judge's reads until its socket has already woken the player.
      const socketReady = new Promise<void>((resolve) =>
        judge.page.on("websocket", (socket) => {
          if (socket.url().includes("/remote-ws"))
            socket.on("framereceived", ({ payload }) => {
              if (String(payload).includes('"ready"')) setTimeout(resolve, 1_500);
            });
        }),
      );
      await judge.page.route("**/_serverFn/**", async (route) => {
        if (route.request().postData()?.includes("judgeEpoch")) await socketReady;
        await route.continue();
      });
    }
    await judge.page.goto((await invite.getAttribute("href"))!);
    await waitForAppHydration(judge.page);
    await expect(player.page.getByText("● judge connected", { exact: true })).toBeVisible();
    await player.page.getByRole("button", { name: "start", exact: true }).click();
  } catch (error) {
    await closeGameSurfaces(surfaces);
    throw error;
  }
  return { surfaces, player, judge };
}

test("a silent Spelling Bee round survives a judge refresh and reaches matching results", async ({
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const { surfaces, player, judge } = await openPairedSpellingBee(browser, testInfo);
  try {
    for (let index = 0; index < 5; index++) {
      const markCorrect = judge.page.getByRole("button", { name: "correct", exact: true });
      await expect(markCorrect).toBeEnabled({ timeout: 15_000 });
      if (index === 1) {
        await judge.page.reload();
        await waitForAppHydration(judge.page);
        await judge.page.getByRole("button", { name: "take over controls", exact: true }).click();
        await expect(markCorrect).toBeEnabled({ timeout: 15_000 });
      }
      const current = await judge.page.locator("#current-item").innerText();
      await markCorrect.click();
      await expect(judge.page.locator("#current-item")).not.toHaveText(current, {
        timeout: 15_000,
      });
      if (index === 0) {
        await judge.page.getByRole("button", { name: "undo last", exact: true }).click();
        await expect(judge.page.locator("#current-item")).toHaveText(current);
        await expect(markCorrect).toBeEnabled();
        await markCorrect.click();
        await expect(judge.page.locator("#current-item")).not.toHaveText(current);
      }
    }
    await expect(
      player.page.getByRole("button", { name: "another round", exact: true }),
    ).toBeVisible();
    await expect(player.page.getByRole("heading", { name: "5", exact: true })).toBeVisible();
    await expect(
      judge.page.getByRole("heading", { name: "Round complete", exact: true }),
    ).toBeVisible();
  } finally {
    await closeGameSurfaces(surfaces);
  }
});

test("a paired round stays in step without constant syncing", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const { surfaces, player, judge } = await openPairedSpellingBee(browser, testInfo);
  try {
    const judgeItem = judge.page.locator("#current-item");
    const playerSkip = player.page.getByRole("button", { name: "skip this word", exact: true });
    await expect(judge.page.getByRole("button", { name: "correct", exact: true })).toBeEnabled();
    const first = await judgeItem.innerText();

    // Nothing changes while the player thinks, so only the 12 second safety sync should run.
    await player.page.waitForTimeout(2_000);
    let syncs = 0;
    player.page.on("request", (request) => {
      if (request.method() === "POST" && request.postData()?.includes("lastCommandSequence"))
        syncs += 1;
    });
    await player.page.waitForTimeout(10_000);
    expect(syncs).toBeLessThanOrEqual(2);

    // The word moves on while the judge has no connection.
    await judge.context.setOffline(true);
    await playerSkip.click();
    await judge.page.waitForTimeout(10_000);
    await expect(judgeItem).toHaveText(first);
    await judge.context.setOffline(false);
    await expect(judgeItem).not.toHaveText(first, { timeout: 8_000 });
    const second = await judgeItem.innerText();

    // The player refreshes mid-round and moves on again.
    await player.page.reload();
    await waitForAppHydration(player.page);
    await playerSkip.click();
    await expect(judgeItem).not.toHaveText(second, { timeout: 8_000 });
  } finally {
    await closeGameSurfaces(surfaces);
  }
});

test("the player hears about a judge whose first read is slow", async ({ browser }, testInfo) => {
  test.setTimeout(60_000);
  // Opening the pair already waits for “judge connected”.
  const { surfaces } = await openPairedSpellingBee(browser, testInfo, {
    slowJudgeRead: true,
    safetySync: false,
  });
  await closeGameSurfaces(surfaces);
});

test("a paired round recovers quickly when requests fail for a few seconds", async ({
  browser,
}, testInfo) => {
  test.setTimeout(60_000);
  const { surfaces, player, judge } = await openPairedSpellingBee(browser, testInfo, {
    safetySync: false,
  });
  /** Fails one page's room requests for 2.5 seconds, while its socket stays open. */
  const failRequests = async (page: Page, marker: string) => {
    let failed = 0;
    await page.route("**/_serverFn/**", async (route) => {
      if (!route.request().postData()?.includes(marker)) return route.continue();
      failed += 1;
      await route.abort();
    });
    return async () => {
      await page.waitForTimeout(2_500);
      expect(failed).toBeGreaterThan(0);
      await page.unroute("**/_serverFn/**");
    };
  };
  try {
    const judgeItem = judge.page.locator("#current-item");
    const markCorrect = judge.page.getByRole("button", { name: "correct", exact: true });
    await expect(markCorrect).toBeEnabled();
    const first = await judgeItem.innerText();

    // The judge misses the next word.
    const restoreJudge = await failRequests(judge.page, "takeover");
    await player.page.getByRole("button", { name: "skip this word", exact: true }).click();
    await expect(markCorrect).toBeDisabled();
    await restoreJudge();
    await expect(markCorrect).toBeEnabled({ timeout: 2_500 });
    await expect(judgeItem).not.toHaveText(first);
    const second = await judgeItem.innerText();

    // The player misses the judge's decision.
    const restorePlayer = await failRequests(player.page, "lastCommandSequence");
    await markCorrect.click();
    await restorePlayer();
    await expect(judgeItem).not.toHaveText(second, { timeout: 4_000 });
  } finally {
    await closeGameSurfaces(surfaces);
  }
});

test("Heads Up supports silent judging, undo, a complete timed round and rematch", async ({
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const surfaces = await Promise.all(
    ["Player", "Judge"].map((role) =>
      openIsolatedGameSurface({
        browser,
        baseURL: String(testInfo.project.use.baseURL),
        role,
        contextOptions: { ...devices["Pixel 7"], reducedMotion: "reduce", serviceWorkers: "block" },
      }),
    ),
  );
  const [player, judge] = surfaces;
  await player.context.addInitScript(() => {
    localStorage.setItem("things:heads-up:v1:preferences", JSON.stringify({ soundEnabled: false }));
  });
  try {
    await player.page.goto("/things/heads-up");
    await waitForAppHydration(player.page);
    await player.page.getByRole("button", { name: "play together", exact: true }).click();
    const invite = player.page.getByRole("link", { name: "open judge view", exact: true });
    await expect(invite).toHaveAttribute("href", /\/things\/judge\//);
    await judge.page.goto((await invite.getAttribute("href"))!);
    await waitForAppHydration(judge.page);
    await expect(player.page.getByText("● judge connected", { exact: true })).toBeVisible();
    await player.page.getByRole("button", { name: "start", exact: true }).click();
    const correct = judge.page.getByRole("button", { name: "correct", exact: true });
    await expect(correct).toBeEnabled({ timeout: 15_000 });
    const first = await judge.page.locator("#current-item").innerText();
    await correct.click();
    await expect(judge.page.locator("#current-item")).not.toHaveText(first);
    await judge.page.getByRole("button", { name: "undo last", exact: true }).click();
    await expect(judge.page.locator("#current-item")).toHaveText(first);
    await expect(correct).toBeEnabled();
    await correct.click();
    await expect(judge.page.locator("#current-item")).not.toHaveText(first);
    await expect(player.page.getByRole("button", { name: "play again", exact: true })).toBeVisible({
      timeout: 80_000,
    });
    await expect(player.page.getByRole("heading", { name: "1", exact: true })).toBeVisible();
    await expect(
      judge.page.getByRole("heading", { name: "Round complete", exact: true }),
    ).toBeVisible();
    await player.page.getByRole("button", { name: "play again", exact: true }).click();
    await expect(correct).toBeEnabled({ timeout: 15_000 });
  } finally {
    await closeGameSurfaces(surfaces);
  }
});
