import { afterEach, describe, expect, it, vi } from "vitest";

import {
  __emailLinksTesting,
  recordCommunicationLinkClick,
} from "@/features/communications/email-links.server";
import {
  communicationLinkKey,
  renderCommunicationMessage,
} from "@/features/communications/email.server";

describe("communication email links", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("signs a destination without putting the recipient in the token", () => {
    vi.stubEnv("AUTH_SECRET", "test-auth-secret");
    const token = __emailLinksTesting.signedToken(
      "11111111-1111-4111-8111-111111111111",
      "/things/spelling-bee",
      new Date(Date.now() + 60_000),
    );
    expect(token).toBeTruthy();
    expect(token).not.toContain("@example.com");
    expect(__emailLinksTesting.verifyToken(token ?? "")).toMatchObject({
      id: "11111111-1111-4111-8111-111111111111",
      destination: "/things/spelling-bee",
    });
  });

  it("rejects altered or expired redirect tokens", async () => {
    vi.stubEnv("AUTH_SECRET", "test-auth-secret");
    const token = __emailLinksTesting.signedToken(
      "22222222-2222-4222-8222-222222222222",
      "https://milkandhenny.com/contact",
      new Date(Date.now() - 1_000),
    );
    expect(__emailLinksTesting.verifyToken(token ?? "")).toBeNull();
    await expect(recordCommunicationLinkClick(`${token ?? ""}altered`)).resolves.toBeNull();
  });

  it("uses the first-party URL in HTML and plain text while previews stay direct", () => {
    const direct = "https://milkandhenny.com/things/spelling-bee";
    const tracked = "https://milkandhenny.com/api/communications/click?token=signed";
    const rendered = renderCommunicationMessage({
      kind: "pitch_nudge",
      subject: "A small invitation",
      body: `[Practise your spelling](${direct})`,
      trackingLinks: new Map([[communicationLinkKey(direct) ?? "", tracked]]),
    });
    expect(rendered.html).toContain(tracked);
    expect(rendered.text).toContain(tracked);
    expect(communicationLinkKey(direct)).toBe("things-spelling-bee");
  });

  it("keeps links to different sites apart when they share a path", () => {
    const urls = [
      "https://maps.example/venue",
      "https://tickets.example/venue",
      "https://milkandhenny.com/venue",
      "https://maps.example/",
      "https://tickets.example/",
    ];
    expect(new Set(urls.map(communicationLinkKey)).size).toBe(urls.length);
  });

  it("sends each link in one email to its own site", () => {
    const body = "[Map](https://maps.example/venue) [Tickets](https://tickets.example/venue)";
    const trackingLinks = new Map(
      ["https://maps.example/venue", "https://tickets.example/venue"].map((url) => [
        communicationLinkKey(url) ?? "",
        `https://milkandhenny.com/click?to=${new URL(url).hostname}`,
      ]),
    );
    const rendered = renderCommunicationMessage({
      kind: "pitch_nudge",
      subject: "Tonight",
      body,
      trackingLinks,
    });
    expect(rendered.html).toContain("click?to=maps.example");
    expect(rendered.html).toContain("click?to=tickets.example");
  });

  it("keeps the same key for this site's own links", () => {
    for (const url of [
      "/things/spelling-bee",
      "https://milkandhenny.com/things/spelling-bee",
      "https://www.milkandhenny.com/things/spelling-bee",
    ])
      expect(communicationLinkKey(url)).toBe("things-spelling-bee");
  });

  it("keeps the same key for videos on this site's media address", async () => {
    vi.stubEnv("VITE_MEDIA_PUBLIC_URL", "https://files.example");
    vi.resetModules();
    const { communicationLinkKey: keyFor } = await import("@/features/communications/email.server");
    expect(keyFor("https://files.example/media/clip.mp4")).toBe("media-clip-mp4");
  });

  it("keeps long links apart and within the stored length", () => {
    const long = `https://maps.example/${"a".repeat(140)}`;
    const keys = [`${long}/one`, `${long}/two`].map((url) => communicationLinkKey(url) ?? "");
    expect(keys[0]).not.toBe(keys[1]);
    for (const key of keys) expect(key.length).toBeLessThanOrEqual(150);
  });
});
