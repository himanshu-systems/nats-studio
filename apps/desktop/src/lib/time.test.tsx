import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { applyAppearance, DEFAULT_APPEARANCE } from "./appearance";
import { fmtClock, fmtDateTime, useTimeFormat } from "./time";

const moment = "2026-12-07T11:58:30.047Z";

describe("times", () => {
  beforeEach(() => localStorage.clear());

  it("writes a moment in each style", () => {
    const local = new Date(moment).toLocaleTimeString();
    expect(fmtClock(moment, "local")).toBe(local);
    expect(fmtClock(moment, "ms")).toContain("047");
    expect(fmtClock(moment, "iso")).toBe("11:58:30.047Z");
    expect(fmtDateTime(moment, "iso")).toBe(moment);
    expect(fmtDateTime(moment, "local")).toBe(new Date(moment).toLocaleString());
    expect(fmtDateTime(moment, "ms")).toContain("047");
    // A moment the server didn't give must not throw.
    for (const style of ["local", "ms", "iso"] as const) {
      expect(fmtClock("", style)).toBe("—");
      expect(fmtDateTime("never", style)).toBe("—");
    }
  });

  it("follows the chosen style as it changes", () => {
    function Stamp() {
      return <span>{useTimeFormat().clock(moment)}</span>;
    }
    render(<Stamp />);
    expect(screen.getByText(new Date(moment).toLocaleTimeString())).toBeInTheDocument();
    act(() => applyAppearance({ ...DEFAULT_APPEARANCE, time: "iso" }, "light"));
    expect(screen.getByText("11:58:30.047Z")).toBeInTheDocument();
  });
});
