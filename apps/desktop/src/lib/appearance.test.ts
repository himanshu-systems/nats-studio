/// <reference types="node" />
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
  ACCENTS,
  applyAppearance,
  contrast,
  cssVars,
  DEFAULT_APPEARANCE,
  loadAppearance,
  paletteFor,
  THEMES,
  type Mode,
} from "./appearance";

const MODES: Mode[] = ["light", "dark"];

describe("themes stay readable", () => {
  for (const theme of THEMES) {
    for (const mode of MODES) {
      it(`${theme.id} ${mode}`, () => {
        const p = theme[mode];
        for (const bg of [p.canvas, p.surface]) {
          expect(contrast(p.content, bg)).toBeGreaterThanOrEqual(7);
          expect(contrast(p.muted, bg)).toBeGreaterThanOrEqual(4.5);
        }
        // Any accent: presets, and colours that are hard to read as picked.
        for (const accent of [...ACCENTS.map((a) => a.id), "#ffff00", "#000000", "#ffffff", "#808080"]) {
          const c = paletteFor({ ...DEFAULT_APPEARANCE, theme: theme.id, accent }, mode);
          expect(contrast(c.accent, c.surface), accent).toBeGreaterThanOrEqual(4.5);
          expect(contrast(c.accent, c.canvas), accent).toBeGreaterThanOrEqual(4.5);
          expect(contrast(c["accent-content"], c.accent), accent).toBeGreaterThanOrEqual(4.5);
        }
      });
    }
  }
});

describe("the default theme", () => {
  it("is the one in index.css", () => {
    const css = readFileSync("src/index.css", "utf8");
    const studio = THEMES[0]!;
    for (const [selector, mode] of [[":root {", "light"], [".dark {", "dark"]] as const) {
      const block = css.slice(css.indexOf(selector), css.indexOf("}", css.indexOf(selector)));
      for (const [token, hex] of Object.entries(studio[mode])) {
        const triplet = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(" ");
        expect(block, `${mode} ${token}`).toContain(`--c-${token}: ${triplet};`);
      }
    }
  });

  it("leaves the stylesheet in charge", () => {
    expect(cssVars(DEFAULT_APPEARANCE, "dark")).toEqual({});
  });
});

describe("remembering the choice", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("style");
  });

  it("applies, stores for the next start, and undoes", () => {
    const chosen = { ...DEFAULT_APPEARANCE, theme: "plum", accent: "green", scale: 110, reduceMotion: true };
    applyAppearance(chosen, "dark");
    const root = document.documentElement;
    expect(root.style.getPropertyValue("--c-canvas")).toBe("20 15 30");
    expect(root.style.getPropertyValue("--c-series-out")).not.toBe("");
    expect(root.dataset.motion).toBe("reduced");
    expect(loadAppearance()).toEqual(chosen);
    const boot = JSON.parse(localStorage.getItem("appearance.boot")!);
    expect(boot.light["--c-canvas"]).toBe("248 245 251");
    expect(boot.dark["--c-canvas"]).toBe("20 15 30");

    applyAppearance(DEFAULT_APPEARANCE, "dark");
    expect(root.style.getPropertyValue("--c-canvas")).toBe("");
    expect(root.style.getPropertyValue("--c-series-out")).toBe("");
    expect(root.dataset.motion).toBe("");
  });

  it("sets fonts and code size, and leaves the theme alone", () => {
    const root = document.documentElement;
    const chosen = {
      ...DEFAULT_APPEARANCE,
      uiFont: "atkinson",
      codeFont: "fira",
      codeSize: 14,
      ligatures: true,
      wrap: true,
    };
    applyAppearance(chosen, "light");
    expect(root.style.getPropertyValue("--font-ui")).toBe('"Atkinson Hyperlegible"');
    expect(root.style.getPropertyValue("--font-code")).toBe('"Fira Code Variable"');
    expect(root.style.getPropertyValue("--code-size")).toBe("14px");
    expect(root.style.getPropertyValue("--c-canvas")).toBe("");
    expect([root.dataset.codeSize, root.dataset.ligatures, root.dataset.wrap]).toEqual(["set", "on", "on"]);
    // The next start applies the same before the first paint.
    const boot = JSON.parse(localStorage.getItem("appearance.boot")!);
    expect(boot.light["--font-ui"]).toBe('"Atkinson Hyperlegible"');
    expect(boot.data).toMatchObject({ codeSize: "set", ligatures: "on", wrap: "on" });

    applyAppearance(DEFAULT_APPEARANCE, "light");
    expect(root.getAttribute("style") || "").toBe("");
    expect([root.dataset.codeSize, root.dataset.ligatures, root.dataset.wrap]).toEqual(["", "", ""]);
  });

  it("ignores stored values it doesn't know", () => {
    localStorage.setItem("appearance", JSON.stringify({ theme: "gone", accent: "red;x", scale: 500, reduceMotion: "yes", uiFont: "url(x)", codeFont: 7, codeSize: 99, time: "epoch", wrap: "no" }));
    expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE);
    localStorage.setItem("appearance", "not json");
    expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE);
    localStorage.setItem("appearance", "null");
    expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE);
  });
});
