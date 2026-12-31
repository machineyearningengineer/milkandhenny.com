import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SCOPE = "root";
const KEY = "mah:admin:v1:root:last-location";

let stored: Map<string, string>;

/** Each call is a fresh visit: same browser storage, nothing held in the page. */
async function visit() {
  vi.resetModules();
  return import("@/features/admin/ui/admin-memory");
}

beforeEach(() => {
  stored = new Map();
  vi.stubGlobal("localStorage", {
    get length() {
      return stored.size;
    },
    key: (index: number) => Array.from(stored.keys())[index] ?? null,
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("the last admin page", () => {
  it("should come back to the same event and tab on the next visit", async () => {
    const search = { view: "events", event: "winter-party", tab: "door" };
    (await visit()).rememberAdminLocation(SCOPE, search);
    expect((await visit()).lastAdminLocation(SCOPE)).toEqual(search);
  });

  it.each([
    [{ view: "events", tab: "invitation", event: "winter-party" }],
    [{ view: "events", tab: "best-dressed", event: "winter-party" }],
    [{ view: "events", eventWorkspace: "pitches" }],
    [{ view: "communications", communicationTab: "delivery" }],
    [{ view: "content", tab: "maintenance" }],
    [{ view: "settings", tab: "guests", open: "winter-party" }],
    [{ view: "transfers" }],
  ])("should keep %o", async (search) => {
    const memory = await visit();
    memory.rememberAdminLocation(SCOPE, search);
    expect((await visit()).lastAdminLocation(SCOPE)).toEqual(search);
  });

  it("should never store a person, ticket, search, sign-in or unsafe slug", async () => {
    const memory = await visit();
    const secret = "someone@example.com";
    for (const view of ["overview", "events", "operations", "communications", "settings", "games"])
      memory.rememberAdminLocation(SCOPE, {
        view,
        event: secret,
        communicationEvent: secret,
        person: secret,
        ticket: secret,
        emailQuery: secret,
        emailStatus: secret,
        open: secret,
        tab: secret,
        next: secret,
      });
    memory.rememberAdminLocation(SCOPE, { view: "operations", person: secret });
    expect([...stored.values()].join()).not.toContain(secret);
    expect(memory.lastAdminLocation(SCOPE)).toEqual({
      view: "operations",
      operationsTab: "people",
    });
  });

  it("should not reopen a form", async () => {
    const memory = await visit();
    expect(memory.adminLocation({ view: "events", tab: "add" })?.tab).toBe("guests");
    expect(memory.adminLocation({ view: "events", tab: "new" })?.tab).toBe("all");
  });

  it.each(["{", "null", "[]", '"events"', '{"view":"gone"}', "{}"])(
    "should ignore a broken saved value: %s",
    async (raw) => {
      stored.set(KEY, raw);
      expect((await visit()).lastAdminLocation(SCOPE)).toBeNull();
    },
  );

  it("should keep the page but drop a tab that no longer exists", async () => {
    stored.set(KEY, '{"view":"events","tab":"retired","event":"winter-party"}');
    const last = (await visit()).lastAdminLocation(SCOPE);
    expect(last).toEqual({ view: "events", tab: undefined, event: "winter-party" });
  });

  it("restores each area independently and keeps Today and explicit destinations available", async () => {
    const memory = await visit();
    memory.rememberAdminLocation(SCOPE, {
      view: "events",
      event: "winter-party",
      tab: "invitation",
    });
    memory.rememberAdminLocation(SCOPE, {
      view: "communications",
      communicationTab: "event-plan",
      communicationEvent: "another-party",
    });
    memory.rememberAdminLocation(SCOPE, {
      view: "content",
      tab: "words",
      editor: true,
      slug: "hidden",
    });
    const restored = await visit();
    expect(restored.rememberedArea(SCOPE, "events")).toMatchObject({
      section: "events",
      event: "winter-party",
      tab: "invitation",
    });
    expect(restored.rememberedArea(SCOPE, "messages")).toMatchObject({
      section: "communications",
      communicationTab: "event-plan",
      communicationEvent: "another-party",
    });
    expect(restored.rememberedArea(SCOPE, "content")).toEqual({ section: "content", tab: "words" });
    expect(restored.lastAdminLocation(SCOPE)).toEqual({
      view: "content",
      editor: true,
      tab: "words",
    });
    expect(restored.rememberedArea(SCOPE, "today")).toBeUndefined();
    expect([...stored.values()].join()).not.toContain("hidden");
  });
  it("should keep two admins on one browser apart", async () => {
    const memory = await visit();
    memory.rememberAdminLocation("one", { view: "games" });
    expect(memory.lastAdminLocation("two")).toBeNull();
  });

  it("should last for the page when storage is blocked", async () => {
    const blocked = () => {
      throw new Error("blocked");
    };
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
    const memory = await visit();
    expect(memory.lastAdminLocation(SCOPE)).toBeNull();
    memory.rememberAdminLocation(SCOPE, { view: "games" });
    expect(memory.lastAdminLocation(SCOPE)).toEqual({ view: "games" });
  });
});

describe("plain /admin", () => {
  it("should be the only address that moves on to the last page", async () => {
    const { isPlainAdminAddress } = await visit();
    expect(isPlainAdminAddress({})).toBe(true);
    expect(isPlainAdminAddress({ view: undefined, auth: "failed", next: "/admin" })).toBe(true);
    expect(isPlainAdminAddress({ view: "overview" })).toBe(false);
    expect(isPlainAdminAddress({ view: "nonsense" })).toBe(false);
    expect(isPlainAdminAddress({ ticket: "abc" })).toBe(false);
  });
});

describe("saved list choices", () => {
  it("should fall back when the saved choice is missing or no longer offered", async () => {
    const { savedChoice } = await visit();
    expect(savedChoice("oldest", "newest", ["newest", "oldest"])).toBe("oldest");
    expect(savedChoice("sideways", "newest", ["newest", "oldest"])).toBe("newest");
    expect(savedChoice(null, "", ["failed"])).toBe("");
  });

  it("should tell the lists on screen, and leave nothing behind when reset", async () => {
    const memory = await visit();
    const key = memory.adminMemoryKey(SCOPE, "list:email-status");
    const changed = vi.fn();
    const stop = memory.subscribeAdminMemory(changed);
    memory.writeAdminMemory(key, "failed");
    expect((await visit()).readAdminMemory(key)).toBe("failed");
    memory.writeAdminMemory(key, null);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(stored.size).toBe(0);
    stop();
  });

  it("should render the usual choice on the server, and a linked one first", async () => {
    vi.resetModules();
    stored.set("mah:admin:v1:admin:list:sort", "oldest");
    const { useAdminChoice } = await import("@/features/admin/ui/hooks/useAdminChoice");
    const List = ({ linked }: { linked?: "newest" | "oldest" }) =>
      useAdminChoice("sort", "newest", ["newest", "oldest"], linked)[0];
    expect(renderToString(createElement(List))).toBe("newest");
    expect(renderToString(createElement(List, { linked: "oldest" }))).toBe("oldest");
  });
});

it("resets only this admin's automatic preferences including unopened areas", async () => {
  const memory = await visit();
  memory.rememberAdminLocation(SCOPE, { view: "events", tab: "invitation" });
  const key = memory.adminMemoryKey(SCOPE, "list:ticket-dark");
  memory.writeAdminMemory(key, "on");
  memory.writeAdminMemory(memory.adminMemoryKey("another", "list:ticket-dark"), "on");
  stored.set("draft", "keep");
  const next = await visit();
  expect(next.readAdminMemory(key)).toBe("on");
  expect(next.resetAdminMemory(SCOPE)).toBe(true);
  expect(next.readAdminMemory(key)).toBeNull();
  expect((await visit()).rememberedArea(SCOPE, "events")).toBeUndefined();
  expect([...stored.values()]).toEqual(["on", "keep"]);
});
