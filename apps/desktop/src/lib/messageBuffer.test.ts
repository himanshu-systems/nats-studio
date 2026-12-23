import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keepNewest, rowWindow, useCoalesced } from "./messageBuffer";

const size = (n: number) => n;

describe("keepNewest", () => {
  it("keeps the newest, up to a count", () => {
    expect(keepNewest([1, 1, 1, 1], size, 3, 100)).toHaveLength(3);
  });

  it("keeps the newest, up to a number of bytes", () => {
    expect(keepNewest([40, 40, 40], size, 10, 100)).toEqual([40, 40]);
  });

  it("always keeps one, however big", () => {
    expect(keepNewest([500, 1], size, 10, 100)).toEqual([500]);
  });
});

describe("rowWindow", () => {
  it("surrounds the row, without running past either end", () => {
    expect(rowWindow(10, 3, 500)).toEqual({ from: 0, to: 10 });
    expect(rowWindow(2000, 0, 500)).toEqual({ from: 0, to: 500 });
    expect(rowWindow(2000, 1000, 500)).toEqual({ from: 750, to: 1250 });
    expect(rowWindow(2000, 1999, 500)).toEqual({ from: 1500, to: 2000 });
  });
});

describe("useCoalesced", () => {
  afterEach(() => vi.useRealTimers());

  it("runs once for a burst, then again for the next one", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const { result } = renderHook(() => useCoalesced(run, 100));
    act(() => {
      for (let i = 0; i < 50; i += 1) result.current();
      vi.advanceTimersByTime(100);
    });
    expect(run).toHaveBeenCalledTimes(1);
    act(() => {
      result.current();
      vi.advanceTimersByTime(100);
    });
    expect(run).toHaveBeenCalledTimes(2);
  });
});
