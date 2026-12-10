import { describe, expect, it } from "vitest";
import { fmtAgo, monotonePath, nearestByTime, splitOnGaps, timeTicks } from "./chartMath";

/** Every y coordinate in a path (control points included). */
const ys = (d: string): number[] => [...d.matchAll(/(-?\d+\.\d),(-?\d+\.\d)/g)].map((m) => Number(m[2]));

describe("monotonePath", () => {
  it("never overshoots the data, even around a spike", () => {
    // y grows downward in SVG: 100 = baseline, 10 = spike top.
    const pts: Array<[number, number]> = [[0, 100], [10, 100], [20, 10], [30, 100], [40, 100]];
    const all = ys(monotonePath(pts));
    expect(Math.min(...all)).toBeGreaterThanOrEqual(10);
    expect(Math.max(...all)).toBeLessThanOrEqual(100);
  });

  it("handles one and two points", () => {
    expect(monotonePath([[5, 5]])).toBe("M5.0,5.0");
    expect(monotonePath([[0, 0], [10, 10]])).toMatch(/^M0\.0,0\.0 C/);
    expect(monotonePath([])).toBe("");
  });
});

describe("splitOnGaps", () => {
  it("breaks the line where samples are missing", () => {
    const p = (t: number) => ({ t, v: 1 });
    const parts = splitOnGaps([p(0), p(1000), p(2000), p(3000), p(9000), p(10000)]);
    expect(parts.map((s) => s.map((x) => x.t))).toEqual([[0, 1000, 2000, 3000], [9000, 10000]]);
  });
});

describe("time axis", () => {
  it("labels a 60 s window in 15 s steps", () => {
    expect(timeTicks(60_000).map((t) => t.label)).toEqual(["-1m", "-45s", "-30s", "-15s", "now"]);
    expect(fmtAgo(90_000)).toBe("1m30s");
    expect(fmtAgo(120_000)).toBe("2m");
  });
});

describe("nearestByTime", () => {
  it("finds the closest sample", () => {
    const pts = [0, 1000, 2000, 3000].map((t) => ({ t, v: t }));
    expect(nearestByTime(pts, 1400)).toBe(1);
    expect(nearestByTime(pts, 1600)).toBe(2);
    expect(nearestByTime(pts, -50)).toBe(0);
    expect(nearestByTime(pts, 99_999)).toBe(3);
    expect(nearestByTime([], 1)).toBe(-1);
  });
});
