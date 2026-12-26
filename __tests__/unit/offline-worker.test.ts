import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { THING_OFFLINE } from "../../features/things/offline";

vi.mock("workbox-core", () => ({ clientsClaim: () => {} }));
vi.mock("workbox-routing", () => ({ registerRoute: () => {} }));

const ORIGIN = "https://example.test";
// The worker is compiled apart from the app, so it must stay out of the app's type program.
const WORKER_PATH = path.resolve(__dirname, "../../src/sw.ts");

const urlOf = (target: RequestInfo | URL) =>
  target instanceof Request ? target.url : String(target);

class MemoryCache {
  entries = new Map<string, Response>();
  async match(target: RequestInfo | URL) {
    return this.entries.get(urlOf(target))?.clone();
  }
  async put(target: RequestInfo | URL, response: Response) {
    this.entries.set(urlOf(target), response);
  }
}

let stores: Map<string, MemoryCache>;
/** What the site serves now: path to body. Anything else is a 404. */
let site: Map<string, string>;
let downloads: string[];
let send: (message: Record<string, unknown>) => Promise<{ state: string }>;

const page = (path: string) => `${ORIGIN}${path}`;
const twinV1 = ["/things/twin", "/assets/twin-v1.js"];
const icebreakerV1 = ["/things/icebreaker", "/assets/icebreaker-v1.js"];

function release(version: string) {
  site = new Map([
    ...[...THING_OFFLINE.twin.requiredAssets, ...THING_OFFLINE.icebreaker.requiredAssets].map(
      (asset) => [asset, asset] as const,
    ),
    ["/things/twin", `twin page ${version}`],
    ["/things/icebreaker", `icebreaker page ${version}`],
    [`/assets/twin-${version}.js`, "twin"],
    [`/assets/icebreaker-${version}.js`, "icebreaker"],
  ]);
}

/** Start the worker a given release ships. Saved copies outlive it, as in a browser. */
async function startWorker(buildId: string) {
  const listeners = new Map<string, (event: unknown) => void>();
  vi.resetModules();
  vi.stubGlobal("__BUILD_ID__", buildId);
  vi.stubGlobal("self", {
    location: new URL(ORIGIN),
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
  });
  await import(/* @vite-ignore */ WORKER_PATH);
  send = async (message) => {
    let reply = { state: "no reply" };
    const work: Promise<unknown>[] = [];
    listeners.get("message")?.({
      data: { buildId, ...message },
      ports: [{ postMessage: (value: { state: string }) => (reply = value) }],
      waitUntil: (promise: Promise<unknown>) => work.push(promise),
    });
    await Promise.all(work);
    return reply;
  };
}

async function prepare(slug: string, paths: string[], refresh = false) {
  downloads = [];
  const { state } = await send({
    type: "PREPARE_THING_OFFLINE",
    slug,
    resourceUrls: paths.map(page),
    refresh,
  });
  return state;
}

async function saved(slug: string, path: string) {
  const names = [...stores.keys()].filter((name) => name.startsWith(`mah-thing-offline:${slug}:`));
  expect(names).toHaveLength(1);
  return (await stores.get(names[0])?.match(page(path)))?.text();
}

beforeEach(async () => {
  stores = new Map();
  downloads = [];
  release("v1");
  vi.stubGlobal("caches", {
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    open: async (name: string) => {
      const cache = stores.get(name) ?? new MemoryCache();
      stores.set(name, cache);
      return cache;
    },
  });
  vi.stubGlobal("fetch", async (request: Request) => {
    const { pathname } = new URL(request.url);
    downloads.push(pathname);
    const body = site.get(pathname);
    if (body === undefined) return new Response("missing", { status: 404 });
    const type = pathname.startsWith("/things/") ? "text/html" : "application/octet-stream";
    return new Response(body, { headers: { "content-type": type } });
  });
  await startWorker("build-1");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("saving a game for offline play", () => {
  it("downloads nothing again when a guest returns from another game", async () => {
    expect(await prepare("twin", twinV1)).toBe("ready");
    expect(downloads).toHaveLength(THING_OFFLINE.twin.requiredAssets.length + twinV1.length);
    expect(await prepare("icebreaker", [...icebreakerV1, "/assets/twin-v1.js"])).toBe("ready");

    // The page lists every file the visit has loaded, including the other game's.
    expect(await prepare("twin", [...twinV1, "/assets/icebreaker-v1.js"])).toBe("ready");
    expect(downloads).toEqual([]);
    expect(await saved("twin", "/things/twin")).toBe("twin page v1");
    expect(await saved("twin", "/assets/twin-v1.js")).toBe("twin");
  });

  it("downloads only a file that no saved game has", async () => {
    await prepare("twin", twinV1);
    site.set("/assets/late-v1.js", "late");
    expect(await prepare("twin", [...twinV1, "/assets/late-v1.js"])).toBe("ready");
    expect(downloads).toEqual(["/assets/late-v1.js"]);
    expect(await saved("twin", "/assets/late-v1.js")).toBe("late");
  });

  it("downloads everything when the guest asks for an update", async () => {
    await prepare("twin", twinV1);
    expect(await prepare("twin", twinV1, true)).toBe("ready");
    expect(downloads).toHaveLength(THING_OFFLINE.twin.requiredAssets.length + twinV1.length);
  });

  it("downloads everything after a new release takes over", async () => {
    await prepare("twin", twinV1);
    release("v2");
    await startWorker("build-2");
    expect(await prepare("twin", ["/things/twin", "/assets/twin-v2.js"])).toBe("ready");
    expect(downloads).toHaveLength(THING_OFFLINE.twin.requiredAssets.length + 2);
    expect(await saved("twin", "/things/twin")).toBe("twin page v2");
  });

  it("keeps an open tab's saved game whole when a release lands mid-visit", async () => {
    await prepare("twin", twinV1);
    await prepare("icebreaker", icebreakerV1);
    release("v2");

    expect(await prepare("twin", [...twinV1, "/assets/icebreaker-v1.js"])).toBe("ready");
    expect(await saved("twin", "/things/twin")).toBe("twin page v1");
    expect(await saved("twin", "/assets/twin-v1.js")).toBe("twin");

    // A file the new release no longer serves must not cost the guest the copy they have.
    expect(await prepare("twin", [...twinV1, "/assets/late-v1.js"])).toBe("failed");
    expect(await saved("twin", "/things/twin")).toBe("twin page v1");
  });

  it("does not pair a new release's page with an open tab's older files", async () => {
    await prepare("icebreaker", [...icebreakerV1, "/assets/twin-v1.js"]);
    release("v2");
    expect(await prepare("twin", twinV1)).toBe("failed");
    expect([...stores.keys()].some((name) => name.startsWith("mah-thing-offline:twin:"))).toBe(
      false,
    );
  });

  it("keeps a page updated from an open tab together with its own files", async () => {
    await prepare("twin", twinV1);
    await prepare("icebreaker", [...icebreakerV1, "/assets/twin-v1.js"]);
    release("v2");
    expect(await prepare("twin", ["/things/twin", "/assets/twin-v2.js"], true)).toBe("ready");

    await prepare("twin", twinV1);
    expect(await saved("twin", "/things/twin")).toBe("twin page v2");
    expect(await saved("twin", "/assets/twin-v2.js")).toBe("twin");
  });
});
