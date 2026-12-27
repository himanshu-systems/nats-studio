import { describe, expect, it } from "vitest";
import { releaseDate, releaseNotes, spans } from "./releaseNotes";

describe("release notes", () => {
  it("keeps only what changed, as headings, items and paragraphs", () => {
    const blocks = releaseNotes("Downloads\n\n## What's new\n### Fixed\n- One thing\n  that wrapped.\n- Another\n\nA closing note.");
    expect(blocks).toMatchObject([
      { kind: "heading", text: "Fixed" },
      { kind: "item", text: "One thing that wrapped." },
      { kind: "item", text: "Another" },
      { kind: "text", text: "A closing note." },
    ]);
  });

  it("leaves out the line that only points at the changelog", () => {
    const body = "## What's new\n\n- One thing\n\nSee the [changelog](https://github.com/o/r/blob/abc123/CHANGELOG.md).";
    expect(releaseNotes(body)).toMatchObject([{ kind: "item", text: "One thing" }]);
  });

  it("shows all of a text that has no What's new part", () => {
    expect(releaseNotes("Small fixes.")).toMatchObject([{ kind: "text", text: "Small fixes." }]);
    expect(releaseNotes("")).toEqual([]);
  });

  it("reads code, bold text and links", () => {
    expect(spans("See **the** `nats` [changelog](https://example.com/c.md).")).toMatchObject([
      { kind: "plain", text: "See " },
      { kind: "strong", text: "the" },
      { kind: "plain", text: " " },
      { kind: "code", text: "nats" },
      { kind: "plain", text: " " },
      { kind: "link", text: "changelog", url: "https://example.com/c.md" },
      { kind: "plain", text: "." },
    ]);
  });

  it("writes the date plainly, or not at all", () => {
    expect(releaseDate("2026-12-22 16:05:06.718 +00:00:00")).toMatch(/2026/);
    expect(releaseDate("2026-12-22T16:05:06Z")).not.toMatch(/16:05/);
    expect(releaseDate(undefined)).toBe("");
  });
});
