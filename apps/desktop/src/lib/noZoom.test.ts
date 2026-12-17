import { describe, expect, it } from "vitest";
import { blockPageZoom, isZoomKey } from "./noZoom";

const key = (k: string, mods: Partial<KeyboardEventInit> = {}): KeyboardEvent =>
  new KeyboardEvent("keydown", { key: k, cancelable: true, ...mods });

describe("blockPageZoom", () => {
  it("knows the zoom shortcuts, and only those", () => {
    expect(isZoomKey({ key: "=", ctrlKey: true, metaKey: false, altKey: false })).toBe(true);
    expect(isZoomKey({ key: "-", ctrlKey: false, metaKey: true, altKey: false })).toBe(true);
    expect(isZoomKey({ key: "0", ctrlKey: true, metaKey: false, altKey: false })).toBe(true);
    expect(isZoomKey({ key: "0", ctrlKey: false, metaKey: false, altKey: false })).toBe(false);
    expect(isZoomKey({ key: "c", ctrlKey: true, metaKey: false, altKey: false })).toBe(false);
  });

  it("cancels zoom keys and Ctrl+wheel, and leaves everything else alone", () => {
    const stop = blockPageZoom(window);
    const zoomIn = key("=", { ctrlKey: true });
    window.dispatchEvent(zoomIn);
    expect(zoomIn.defaultPrevented).toBe(true);
    const copy = key("c", { ctrlKey: true });
    window.dispatchEvent(copy);
    expect(copy.defaultPrevented).toBe(false);
    const ctrlWheel = new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, cancelable: true });
    window.dispatchEvent(ctrlWheel);
    expect(ctrlWheel.defaultPrevented).toBe(true);
    const scroll = new WheelEvent("wheel", { deltaY: -100, cancelable: true });
    window.dispatchEvent(scroll);
    expect(scroll.defaultPrevented).toBe(false);
    stop();
    const after = key("=", { ctrlKey: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });
});
