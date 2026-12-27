/**
 * The text of a release, as the updater hands it over, is the GitHub release
 * page: download instructions and Markdown. Inside the app only what changed
 * is worth reading, laid out rather than as source.
 */

export type NoteBlock = { id: number; kind: "heading" | "item" | "text"; text: string };

/** The release page's pointer to the changelog, which can't be followed from here. */
const CHANGELOG_LINE = /^see the \[changelog\]\([^()\s]+\)\.?$/i;

/** From the "What's new" heading on; the whole text when there is none. */
function changes(body: string): string {
  const at = /^#{1,6}\s*what[’']s new\s*$/im.exec(body);
  return at ? body.slice(at.index + at[0].length) : body;
}

export function releaseNotes(body: string): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  // Whether the next plain line carries on the block above it.
  let open = false;
  for (const raw of changes(body).split("\n")) {
    const line = raw.trim();
    const heading = /^#{1,6}\s+(\S.*)$/.exec(line);
    const item = /^[-*]\s+(\S.*)$/.exec(line);
    const id = blocks.length;
    if (!line) open = false;
    else if (heading) {
      blocks.push({ id, kind: "heading", text: heading[1]! });
      open = false;
    } else if (item) {
      blocks.push({ id, kind: "item", text: item[1]! });
      open = true;
    } else if (open) blocks.at(-1)!.text += ` ${line.replace(/^>\s*/, "")}`;
    else {
      blocks.push({ id, kind: "text", text: line.replace(/^>\s*/, "") });
      open = true;
    }
  }
  return blocks.filter((block) => !CHANGELOG_LINE.test(block.text));
}

export type Span = { at: number; kind: "plain" | "code" | "strong" | "link"; text: string; url?: string };

/** The Markdown within a line: `code`, **bold** and [links](url). */
export function spans(text: string): Span[] {
  const out: Span[] = [];
  // Each part stops where the next could start, so an unclosed one costs one pass.
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^[\]]+)\]\(([^()\s[]+)\)/g;
  let from = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index > from) out.push({ at: from, kind: "plain", text: text.slice(from, m.index) });
    const at = m.index;
    if (m[1] !== undefined) out.push({ at, kind: "code", text: m[1] });
    else if (m[2] !== undefined) out.push({ at, kind: "strong", text: m[2] });
    else out.push({ at, kind: "link", text: m[3]!, url: m[4] });
    from = m.index + m[0].length;
  }
  if (from < text.length) out.push({ at: from, kind: "plain", text: text.slice(from) });
  return out;
}

/** "22 Dec 2026" from the updater's timestamp, or nothing when it has none. */
export function releaseDate(value: string | undefined): string {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(value ?? "")?.[0];
  if (!day) return "";
  // The day the release was made, wherever it is read.
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
