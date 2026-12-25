import {
  devices,
  expect,
  test,
  type Browser,
  type Page,
  type Route,
  type TestInfo,
} from "@playwright/test";
import {
  closeGameSurfaces,
  openIsolatedGameSurface,
  waitForAppHydration,
} from "./support/multiplayer";

const NAME_TAKEN = "That name is already in the room";
const SERVER_FUNCTIONS = "**/_serverFn/**";
const isJoin = (route: Route) => Boolean(route.request().postData()?.includes('"joinId"'));

const games = [
  {
    path: "/things/liars",
    functions: "/features/things/liars/liars-room.functions.ts",
    create: "createLiarsRoomFn",
    join: "joinLiarsRoomFn",
    settings: { mode: "mafia" },
  },
  {
    path: "/things/same-brain",
    functions: "/features/things/same-brain/same-brain-room.functions.ts",
    create: "createSameBrainRoomFn",
    join: "joinSameBrainRoomFn",
    settings: {},
  },
];

/** Opens one phone per name, plus a new room for them to join. */
async function openPhones(
  browser: Browser,
  testInfo: TestInfo,
  game: (typeof games)[number],
  names: string[],
) {
  const phones = await Promise.all(
    names.map((role) =>
      openIsolatedGameSurface({
        browser,
        baseURL: String(testInfo.project.use.baseURL),
        role,
        contextOptions: { ...devices["Pixel 7"], serviceWorkers: "block" },
      }),
    ),
  );
  const page = phones[0].page;
  await page.goto("/things");
  await waitForAppHydration(page);
  const room = await page.evaluate(async ({ functions, create, settings }) => {
    const api = await import(/* @vite-ignore */ functions);
    return (await api[create]({ data: settings })) as { roomId: string; joinToken: string };
  }, game);
  return { phones, room, invite: `${game.path}/${room.roomId}#join=${room.joinToken}` };
}

/**
 * Opens an invite and types a name. An invite joins by itself with a suggested name, so that first
 * request is dropped before it reaches the server, which leaves the name form open.
 */
async function openJoinForm(page: Page, invite: string, name: string) {
  const drop = (route: Route) => (isJoin(route) ? route.abort() : route.fallback());
  await page.route(SERVER_FUNCTIONS, drop);
  await page.goto(invite);
  await expect(page.getByText("Could not join.", { exact: false })).toBeVisible({
    timeout: 30_000,
  });
  await page.unroute(SERVER_FUNCTIONS, drop);
  await page.getByLabel("your name").fill(name);
}

async function pressJoin(page: Page) {
  await page.getByRole("button", { name: "join the room", exact: true }).click();
}

for (const game of games) {
  test.describe(game.path, () => {
    test("asks the second person with the same name to choose another", async ({
      browser,
    }, testInfo) => {
      test.setTimeout(120_000);
      const { phones, invite } = await openPhones(browser, testInfo, game, ["Maya", "maya"]);
      const [first, second] = phones;
      try {
        await openJoinForm(first.page, invite, "Maya");
        await pressJoin(first.page);
        const roster = first.page.getByRole("list", { name: "Players in the room" });
        await expect(roster).toContainText(/Maya\s*you/, { timeout: 30_000 });

        await openJoinForm(second.page, invite, "maya");
        await pressJoin(second.page);
        await expect(second.page.getByRole("status").getByText(NAME_TAKEN)).toBeVisible({
          timeout: 30_000,
        });
        await second.page.getByLabel("your name").fill("Maya B");
        await pressJoin(second.page);
        const secondRoster = second.page.getByRole("list", { name: "Players in the room" });
        await expect(secondRoster).toContainText(/Maya B\s*you/, { timeout: 30_000 });
        await expect(secondRoster.getByRole("listitem")).toHaveCount(2);
      } finally {
        await closeGameSurfaces(phones);
      }
    });

    for (const retry of ["the button", "a reload"]) {
      test(`keeps one seat when the first reply is lost and ${retry} tries again`, async ({
        browser,
      }, testInfo) => {
        test.setTimeout(120_000);
        const { phones, invite } = await openPhones(browser, testInfo, game, ["Maya"]);
        const page = phones[0].page;
        try {
          await openJoinForm(page, invite, "Maya");
          let lost = 0;
          await page.route(SERVER_FUNCTIONS, async (route) => {
            if (lost || !isJoin(route)) return route.fallback();
            lost += 1;
            const reply = await route.fetch();
            expect(reply.ok()).toBe(true);
            await route.abort();
          });
          await pressJoin(page);
          await expect.poll(() => lost, { timeout: 30_000 }).toBe(1);
          await expect(page.getByText("Could not join.", { exact: false })).toBeVisible({
            timeout: 30_000,
          });

          if (retry === "a reload") await page.reload();
          else await pressJoin(page);
          const roster = page.getByRole("list", { name: "Players in the room" });
          await expect(roster).toContainText(/Maya\s*you/, { timeout: 30_000 });
          await expect(roster.getByRole("listitem")).toHaveCount(1);
        } finally {
          await closeGameSurfaces(phones);
        }
      });
    }

    test("still seats a page that was open before an update", async ({ browser }, testInfo) => {
      test.setTimeout(120_000);
      const { phones, room, invite } = await openPhones(browser, testInfo, game, ["Daniel"]);
      const page = phones[0].page;
      try {
        const joins = await page.evaluate(
          async ({ functions, join, roomId, joinToken }) => {
            const api = await import(/* @vite-ignore */ functions);
            const data = { roomId, joinToken, name: "Maya", joinId: `${roomId}:maya` };
            return [await api[join]({ data }), await api[join]({ data })] as Array<{
              ok: boolean;
              playerId?: string;
            }>;
          },
          { ...game, ...room },
        );
        expect(joins.map(({ ok }) => ok)).toEqual([true, true]);
        expect(joins[1].playerId).toBe(joins[0].playerId);

        await openJoinForm(page, invite, "Daniel");
        await pressJoin(page);
        const roster = page.getByRole("list", { name: "Players in the room" });
        await expect(roster).toContainText(/Daniel\s*you/, { timeout: 30_000 });
        await expect(roster.getByRole("listitem")).toHaveCount(2);
      } finally {
        await closeGameSurfaces(phones);
      }
    });
  });
}
