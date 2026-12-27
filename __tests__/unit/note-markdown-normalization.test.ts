import { describe, expect, it } from "vitest";
import { createWord, getWord, updateWord } from "@/features/words/store.server";

function uniqueSlug(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

describe("note markdown normalization", () => {
  it("normalizes relative media refs to words/media/{slug}", async () => {
    const slug = uniqueSlug("md-media");
    await createWord({
      slug,
      title: "Markdown media refs",
      markdown: "![hero](hero.webp)\n\n![cover](images/cover.webp)",
      type: "blog",
      visibility: "private",
    });

    const note = await getWord(slug);
    expect(note?.markdown).toContain(`![hero](words/media/${slug}/hero.webp)`);
    expect(note?.markdown).toContain(`![cover](words/media/${slug}/images/cover.webp)`);
  });

  it("normalizes assets shorthand and typed refs", async () => {
    const slug = uniqueSlug("md-assets");
    await createWord({
      slug,
      title: "Markdown assets refs",
      markdown: "![logo](assets/brand-kit/logo.webp)\n\n![hero](blog/shared-post/hero.webp)",
      type: "blog",
      visibility: "private",
    });

    const note = await getWord(slug);
    expect(note?.markdown).toContain("![logo](words/assets/brand-kit/logo.webp)");
    expect(note?.markdown).toContain("![hero](words/media/shared-post/hero.webp)");
  });

  it("preserves non-file and internal route links", async () => {
    const slug = uniqueSlug("md-links");
    await createWord({
      slug,
      title: "Markdown links",
      markdown: "[about](/about)\n\n[pics](/pics/milk-and-henny-jan-2026#masonry)",
      type: "blog",
      visibility: "private",
    });

    const note = await getWord(slug);
    expect(note?.markdown).toContain("[about](/about)");
    expect(note?.markdown).toContain("[pics](/pics/milk-and-henny-jan-2026#masonry)");
  });

  it("normalizes markdown when updating a note", async () => {
    const slug = uniqueSlug("md-update");
    await createWord({
      slug,
      title: "Markdown update",
      markdown: "start",
      type: "blog",
      visibility: "private",
    });

    await updateWord(slug, {
      markdown: "![hero](/hero.webp)\n\n![asset](/assets/shared/icon.webp)",
    });

    const note = await getWord(slug);
    expect(note?.markdown).toContain(`![hero](words/media/${slug}/hero.webp)`);
    expect(note?.markdown).toContain("![asset](words/assets/shared/icon.webp)");
  });

  it("keeps links to other places and still resolves the word's own files", async () => {
    const slug = uniqueSlug("md-elsewhere");
    const kept = [
      "[mail](mailto:hi@example.com)",
      "[phone](tel:020.7946.0000)",
      "[calendar](/events/party.ics)",
      "[guide](/docs/guide.pdf)",
      "![walk](/media/events/walking.gif)",
      "[feed](/feed.xml)",
      "![remote](//cdn.example.com/photo.jpg)",
    ];
    await createWord({
      slug,
      title: "Links elsewhere",
      markdown: [...kept, "![photo](photo.jpg)", "![other](/words/media/x/y.jpg)"].join("\n\n"),
      type: "blog",
      visibility: "private",
    });

    const saved = (await getWord(slug))?.markdown ?? "";
    expect(saved.split("\n\n")).toEqual([
      ...kept,
      `![photo](words/media/${slug}/photo.jpg)`,
      "![other](words/media/x/y.jpg)",
    ]);
    await updateWord(slug, { title: "Saved again", markdown: saved });
    expect((await getWord(slug))?.markdown).toBe(saved);
  });
});
