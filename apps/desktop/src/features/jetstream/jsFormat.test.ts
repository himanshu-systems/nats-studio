import { describe, expect, it } from "vitest";
import { durationInput, fmtAge, fmtBytes, fmtCount, fmtDuration, parseCount, parseDuration, parseSize, sizeInput } from "./jsFormat";

describe("fmtBytes", () => {
  it.each([
    [0, "0 B"],
    [1023, "1023 B"],
    [1536, "1.5 KiB"],
    [812 * 1024 ** 2, "812 MiB"],
    [1024 ** 3, "1.0 GiB"],
  ])("%d → %s", (n, s) => expect(fmtBytes(n)).toBe(s));
});

describe("fmtCount", () => {
  it.each([
    [9, "9"],
    [9_500, "9,500"],
    [44_000, "44k"],
    [1_204_511, "1.2M"],
    [3_000_000_000, "3B"],
  ])("%d → %s", (n, s) => expect(fmtCount(n)).toBe(s));
});

describe("fmtDuration", () => {
  it.each([
    [0, "0s"],
    [250, "250ms"],
    [90_000, "1m30s"],
    [7 * 86_400_000, "7d"],
    [90_000_000, "1d1h"],
  ])("%d → %s", (ms, s) => expect(fmtDuration(ms)).toBe(s));
});

describe("parseDuration", () => {
  it.each([
    ["", undefined],
    ["30", 30_000],
    ["7d", 7 * 86_400_000],
    ["1h30m", 5_400_000],
    ["250ms", 250],
    ["2m 10s", 130_000],
    ["1.5h", 5_400_000],
    ["abc", null],
    ["7x", null],
    ["0s", null],
  ])("%j → %j", (raw, ms) => expect(parseDuration(raw)).toBe(ms));

  it("round-trips with fmtDuration", () => {
    for (const ms of [1000, 90_000, 5_400_000, 7 * 86_400_000]) expect(parseDuration(fmtDuration(ms))).toBe(ms);
  });
});

describe("parseSize", () => {
  it.each([
    ["", undefined],
    ["1048576", 1_048_576],
    ["512MiB", 512 * 1024 ** 2],
    ["1GB", 1e9],
    ["64k", 64_000],
    ["1.5 GiB", 1.5 * 1024 ** 3],
    ["12 parsecs", null],
    ["-5", null],
  ])("%j → %j", (raw, b) => expect(parseSize(raw)).toBe(b));
});

describe("parseCount", () => {
  it.each([
    ["", undefined],
    ["1_000_000", 1_000_000],
    ["1,000", 1000],
    ["0", null],
    ["1.5", null],
  ])("%j → %j", (raw, n) => expect(parseCount(raw)).toBe(n));
});

describe("fmtAge", () => {
  it("formats elapsed time", () => {
    const now = Date.parse("2026-12-07T12:00:00Z");
    expect(fmtAge("2026-12-07T11:58:30Z", now)).toBe("1m30s ago");
    expect(fmtAge("2026-12-07T11:59:39.132Z", now)).toBe("20s ago");
    expect(fmtAge("garbage", now)).toBe("—");
  });
});

describe("fmtDuration adjacency", () => {
  it("never skips a unit between the two it shows", () => {
    expect(fmtDuration(12 * 86_400_000 + 3_000)).toBe("12d");
    expect(fmtDuration(3_600_000 + 5_000)).toBe("1h");
    expect(fmtDuration(90_061_000)).toBe("1d1h");
  });
});

describe("exact edit inputs", () => {
  it("round-trips sizes exactly, including ones that are not a whole unit", () => {
    for (const n of [1, 1000, 1024, 1_000_000, 10 * 1024 ** 3, 1536, 5 * 1024 ** 4]) {
      expect(parseSize(sizeInput(n))).toBe(n);
    }
    expect(sizeInput(10 * 1024 ** 3)).toBe("10GiB");
    expect(sizeInput(1_000_000)).toBe("1000000");
    expect(sizeInput(undefined)).toBe("");
  });

  it("round-trips durations exactly", () => {
    for (const ms of [1, 250, 1000, 90_000, 120_000, 7 * 86_400_000, 90_061_001]) {
      expect(parseDuration(durationInput(ms))).toBe(ms);
    }
    expect(durationInput(90_061_000)).toBe("1d1h1m1s");
    expect(durationInput(undefined)).toBe("");
  });
});
