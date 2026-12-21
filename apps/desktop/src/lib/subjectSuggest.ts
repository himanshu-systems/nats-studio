/**
 * Subject suggestions for subject inputs (Live Tail): pure matching and
 * ranking over subjects gathered from the server and from recent use.
 */

export type SuggestionSource = "recent" | "stored" | "stream" | "consumer" | "wildcard";

export interface SubjectSuggestion {
  subject: string;
  source: SuggestionSource;
  /** Messages stored on this subject, for `stored` and rolled-up `wildcard`. */
  count?: number;
  /** Where it came from, e.g. the stream name. */
  detail?: string;
}

/** NATS subject match: `*` is one token, a trailing `>` is one or more. */
export function subjectMatches(pattern: string, subject: string): boolean {
  const p = pattern.split(".");
  const s = subject.split(".");
  for (let i = 0; i < p.length; i += 1) {
    const tok = p[i];
    if (tok === ">") return i === p.length - 1 && s.length > i;
    if (i >= s.length) return false;
    if (tok !== "*" && tok !== s[i]) return false;
  }
  return p.length === s.length;
}

const SOURCE_RANK: Record<SuggestionSource, number> = { recent: 0, wildcard: 1, stored: 2, stream: 3, consumer: 4 };

/**
 * Rank suggestions for what's typed so far.
 * - Empty input: recent subjects, then the busiest stored subjects.
 * - Text: subjects starting with it (case-insensitive), then containing it;
 *   with wildcards in it, the concrete subjects it would match.
 * - Drill-down: for text ending in `.` (or a partial last token), one
 *   `prefix.<token>.>` per next-level branch, with the messages under it, so
 *   you can explore the subject tree without knowing it.
 */
export function suggestSubjects(input: string, pool: SubjectSuggestion[], limit = 12): SubjectSuggestion[] {
  const q = input.trim();
  const seen = new Set<string>();
  const out: SubjectSuggestion[] = [];
  const push = (s: SubjectSuggestion): void => {
    if (seen.has(s.subject) || s.subject === q) return;
    seen.add(s.subject);
    out.push(s);
  };
  // Same subject from several sources: keep the most useful one, summing counts.
  const bySubject = new Map<string, SubjectSuggestion>();
  for (const s of pool) {
    const cur = bySubject.get(s.subject);
    if (!cur || SOURCE_RANK[s.source] < SOURCE_RANK[cur.source]) {
      bySubject.set(s.subject, { ...s, count: s.count ?? cur?.count });
    }
  }
  const all = [...bySubject.values()];
  const byRank = (a: SubjectSuggestion, b: SubjectSuggestion): number =>
    SOURCE_RANK[a.source] - SOURCE_RANK[b.source] || (b.count ?? 0) - (a.count ?? 0) || a.subject.localeCompare(b.subject);

  if (q === "") {
    all.sort(byRank).forEach(push);
    return out.slice(0, limit);
  }

  if (/[*>]/.test(q)) {
    // A pattern: show what it matches (concrete subjects only).
    all
      .filter((s) => !/[*>]/.test(s.subject) && subjectMatches(q, s.subject))
      .sort(byRank)
      .forEach(push);
    return out.slice(0, limit);
  }

  const lower = q.toLowerCase();
  const concrete = all.filter((s) => !/[*>]/.test(s.subject));
  for (const w of drillDown(q, concrete)) push(w);
  all
    .filter((s) => s.subject.toLowerCase().startsWith(lower))
    .sort(byRank)
    .forEach(push);
  all
    .filter((s) => !s.subject.toLowerCase().startsWith(lower) && s.subject.toLowerCase().includes(lower))
    .sort(byRank)
    .forEach(push);
  return out.slice(0, limit);
}

/** `orders.` / `orders.e` → `orders.eu.>`, `orders.us.>` (branches with deeper levels). */
function drillDown(q: string, concrete: SubjectSuggestion[]): SubjectSuggestion[] {
  const cut = q.lastIndexOf(".");
  const base = cut === -1 ? "" : q.slice(0, cut + 1);
  const partial = q.slice(cut + 1).toLowerCase();
  const depth = base === "" ? 0 : base.split(".").length - 1;
  const groups = new Map<string, number>();
  for (const s of concrete) {
    if (!s.subject.startsWith(base)) continue;
    const toks = s.subject.split(".");
    if (toks.length <= depth + 1) continue; // no deeper level under this branch
    const next = toks[depth]!;
    if (!next.toLowerCase().startsWith(partial)) continue;
    const key = `${base}${next}.>`;
    groups.set(key, (groups.get(key) ?? 0) + (s.count ?? 0));
  }
  return [...groups.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([subject, count]) => ({ subject, source: "wildcard" as const, count: count || undefined }));
}

// --- Recent subjects (per machine, not per connection) ----------------------

const RECENT_KEY = "ns.recentSubjects";
const MAX_RECENT = 15;

export function loadRecentSubjects(storage: Pick<Storage, "getItem"> = localStorage): string[] {
  try {
    const raw = JSON.parse(storage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((s): s is string => typeof s === "string").slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

export function rememberSubject(subject: string, storage: Pick<Storage, "getItem" | "setItem"> = localStorage): string[] {
  const s = subject.trim();
  if (s === "") return loadRecentSubjects(storage);
  const next = [s, ...loadRecentSubjects(storage).filter((x) => x !== s)].slice(0, MAX_RECENT);
  try {
    storage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Storage full or unavailable: suggestions just won't remember it.
  }
  return next;
}
