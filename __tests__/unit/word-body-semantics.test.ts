import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WordBody } from "@/features/words/components/ui/WordBody";

describe("word body semantics", () => {
  it("demotes imported top-level headings so the page keeps a single h1", () => {
    const html = renderToStaticMarkup(
      React.createElement(WordBody, { content: "# Imported title\n\nBody copy." }),
    );

    expect(html).not.toContain("<h1");
    expect(html).toContain('<h2 id="imported-title">Imported title</h2>');
  });

  it.each([false, true])("keeps email and site links intact (private word: %s)", (privateMedia) => {
    const html = renderToStaticMarkup(
      React.createElement(WordBody, {
        content: "[mail](mailto:hi@example.com) [calendar](/events/party.ics)",
        wordSlug: "my-word",
        privateMedia,
      }),
    );

    expect(html).toContain('<a href="mailto:hi@example.com"');
    expect(html).toContain('<a href="/events/party.ics"');
  });

  it("still drops links that run scripts", () => {
    const html = renderToStaticMarkup(
      React.createElement(WordBody, {
        content: "[run](JavaScript:alert(1)) [data](data:text/html,hi)",
        wordSlug: "my-word",
      }),
    );

    expect(html).not.toContain("href");
  });
});
