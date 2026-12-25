import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyAppearance, DEFAULT_APPEARANCE } from "./appearance";
import { startPage, useJsTarget, useUiStore } from "./uiStore";

describe("JetStream deep links", () => {
  beforeEach(() => useUiStore.setState({ view: "streams", jsTarget: null }));

  it("switches view and delivers the target once to the addressed view", () => {
    const apply = vi.fn();
    renderHook(() => useJsTarget("consumerlab", apply));

    act(() => useUiStore.getState().openJetStream({ view: "consumerlab", stream: "ORDERS", consumer: "worker" }));
    expect(useUiStore.getState().view).toBe("consumerlab");
    expect(apply).toHaveBeenCalledExactlyOnceWith({ view: "consumerlab", stream: "ORDERS", consumer: "worker" });
    expect(useUiStore.getState().jsTarget).toBeNull();
  });

  it("ignores targets meant for another view", () => {
    const apply = vi.fn();
    renderHook(() => useJsTarget("browser", apply));
    act(() => useUiStore.getState().openJetStream({ view: "consumerlab", stream: "ORDERS" }));
    expect(apply).not.toHaveBeenCalled();
    expect(useUiStore.getState().jsTarget).not.toBeNull();
  });
});

describe("what is remembered", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  /** A restart of the app keeps `localStorage` only. */
  const restart = () => sessionStorage.clear();

  it("starts on the last page only when asked to", () => {
    useUiStore.setState({ view: "overview" });
    useUiStore.getState().setView("publisher");
    restart();
    expect(startPage()).toBe("overview");
    applyAppearance({ ...DEFAULT_APPEARANCE, reopenLastPage: true }, "light");
    expect(startPage()).toBe("publisher");
    localStorage.setItem("ns.lastPage", "a-page-that-is-gone");
    expect(startPage()).toBe("overview");
  });

  it("comes back to the same page when the window reloads", () => {
    useUiStore.setState({ view: "overview" });
    useUiStore.getState().setView("livetail");
    expect(startPage()).toBe("livetail");
  });

  it("keeps the sidebar as it was left", () => {
    useUiStore.setState({ sidebarCollapsed: false });
    useUiStore.getState().toggleSidebar();
    expect(localStorage.getItem("ns.sidebarCollapsed")).toBe("true");
  });
});
