import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { forget, loadRecent, MAX_RECENT, remember, useRecent } from "./recents";

beforeEach(() => localStorage.clear());

describe("recently used", () => {
  it("keeps the newest first, once each, and only so many", () => {
    for (let i = 0; i < MAX_RECENT + 5; i += 1) remember("stream", `S${i}`);
    remember("stream", " S10 ");
    remember("stream", "  ");
    expect(loadRecent("stream")[0]).toBe("S10");
    expect(loadRecent("stream")).toHaveLength(MAX_RECENT);
    expect(loadRecent("stream").filter((s) => s === "S10")).toHaveLength(1);
  });

  it("keeps each kind apart, and subjects where earlier releases put them", () => {
    remember("subject", "orders.new");
    remember("queueGroup", "workers");
    expect(JSON.parse(localStorage.getItem("ns.recentSubjects")!)).toEqual(["orders.new"]);
    expect(loadRecent("queueGroup")).toEqual(["workers"]);
  });

  it("updates whoever is showing the list", () => {
    const { result } = renderHook(() => useRecent("subject"));
    expect(result.current).toEqual([]);
    act(() => void remember("subject", "a.b"));
    expect(result.current).toEqual(["a.b"]);
    act(() => forget("subject", "a.b"));
    expect(result.current).toEqual([]);
  });

  it("starts again when what's stored is damaged", () => {
    localStorage.setItem("ns.recentSubjects", "{oops");
    expect(loadRecent("subject")).toEqual([]);
  });
});
