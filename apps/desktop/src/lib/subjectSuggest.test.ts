import { describe, expect, it } from "vitest";
import { loadRecentSubjects, rememberSubject, subjectMatches, suggestSubjects, type SubjectSuggestion } from "./subjectSuggest";

const stored = (subject: string, count: number): SubjectSuggestion => ({ subject, source: "stored", count, detail: "ORDERS" });

const pool: SubjectSuggestion[] = [
  stored("orders.eu.created", 30),
  stored("orders.eu.paid", 10),
  stored("orders.us.created", 5),
  stored("payments.card", 2),
  { subject: "orders.>", source: "stream", detail: "ORDERS" },
  { subject: "lab.deliver.pusher", source: "consumer", detail: "pusher" },
  { subject: "demo.hello", source: "recent" },
];

describe("subjectMatches", () => {
  it.each([
    ["orders.*.created", "orders.eu.created", true],
    ["orders.>", "orders.eu.created", true],
    ["orders.>", "orders", false],
    ["orders.*", "orders.eu.created", false],
    ["orders.eu.created", "orders.eu.created", true],
    [">", "anything.at.all", true],
  ])("%s ~ %s = %s", (p, s, want) => expect(subjectMatches(p, s)).toBe(want));
});

describe("suggestSubjects", () => {
  it("shows recent first, then the busiest subjects, when nothing is typed", () => {
    expect(suggestSubjects("", pool, 3).map((s) => s.subject)).toEqual(["demo.hello", "orders.eu.created", "orders.eu.paid"]);
  });

  it("drills down the subject tree, with message counts per branch", () => {
    const got = suggestSubjects("orders.", pool);
    expect(got.slice(0, 2)).toEqual([
      { subject: "orders.eu.>", source: "wildcard", count: 40 },
      { subject: "orders.us.>", source: "wildcard", count: 5 },
    ]);
    expect(got.map((s) => s.subject)).toContain("orders.eu.created");
    expect(suggestSubjects("orders.u", pool)[0]).toMatchObject({ subject: "orders.us.>" });
  });

  it("matches anywhere in the subject, case-insensitively", () => {
    expect(suggestSubjects("PAID", pool).map((s) => s.subject)).toEqual(["orders.eu.paid"]);
    expect(suggestSubjects("deliver", pool)[0]).toMatchObject({ subject: "lab.deliver.pusher", source: "consumer" });
  });

  it("lists what a wildcard pattern would receive", () => {
    expect(suggestSubjects("orders.*.created", pool).map((s) => s.subject)).toEqual(["orders.eu.created", "orders.us.created"]);
  });

  it("doesn't suggest exactly what is already typed", () => {
    expect(suggestSubjects("payments.card", pool).map((s) => s.subject)).not.toContain("payments.card");
  });
});

describe("recent subjects", () => {
  it("keeps the newest first, without duplicates", () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    rememberSubject("a.>", storage);
    rememberSubject("b.>", storage);
    rememberSubject("a.>", storage);
    expect(loadRecentSubjects(storage)).toEqual(["a.>", "b.>"]);
    mem.set("ns.recentSubjects", "not json");
    expect(loadRecentSubjects(storage)).toEqual([]);
  });
});

describe("recently used subjects in suggestions", () => {
  const recent = (subject: string, age: number) => ({ subject, source: "recent" as const, age });

  it("are offered newest first, not alphabetically", () => {
    const out = suggestSubjects("", [recent("z.last.used", 0), recent("a.used.before", 1)]);
    expect(out.map((s) => s.subject)).toEqual(["z.last.used", "a.used.before"]);
  });

  it("leave room for what's on the server", () => {
    const pool = [
      ...Array.from({ length: 15 }, (_, i) => recent(`used.${i}`, i)),
      ...Array.from({ length: 15 }, (_, i) => ({ subject: `stored.${i}`, source: "stored" as const, count: i })),
    ];
    const out = suggestSubjects("", pool);
    expect(out.filter((s) => s.source === "recent").map((s) => s.subject)).toEqual(
      Array.from({ length: 8 }, (_, i) => `used.${i}`),
    );
    expect(out.filter((s) => s.source === "stored")).toHaveLength(4);
  });
});

describe("NATS's own subjects", () => {
  const pool = [
    { subject: "$KV.config.timeout", source: "stored" as const, count: 9 },
    { subject: "$O.files.C.x1", source: "stored" as const, count: 1 },
    { subject: "orders.new", source: "stored" as const, count: 1 },
    { subject: "$JS.API.INFO", source: "recent" as const, age: 0 },
  ];

  it("stay out of the way until a $ is typed, unless used before", () => {
    expect(suggestSubjects("", pool).map((s) => s.subject)).toEqual(["$JS.API.INFO", "orders.new"]);
    expect(suggestSubjects("$KV", pool).map((s) => s.subject)).toContain("$KV.config.timeout");
  });
});
