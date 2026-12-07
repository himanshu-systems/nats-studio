import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useJsTarget, useUiStore } from "./uiStore";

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
