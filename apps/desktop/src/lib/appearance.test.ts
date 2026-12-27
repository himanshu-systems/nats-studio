/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
  ACCENTS,
  applyAppearance,
  contrast,
  cssVars,
  DEFAULT_APPEARANCE,
  loadAppearance,
  paletteFor,
  stepZoom,
  THEMES,
  ZOOM_STEPS,
  type Mode,
} from "./appearance";
import tailwind from "../../tailwind.config";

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

  it("sets fonts and text size, and leaves the theme alone", () => {
    const root = document.documentElement;
    const chosen = { ...DEFAULT_APPEARANCE, uiFont: "atkinson", codeFont: "fira", textSize: 115, ligatures: true, wrap: true };
    applyAppearance(chosen, "light");
    expect(root.style.getPropertyValue("--font-ui")).toBe('"Atkinson Hyperlegible"');
    expect(root.style.getPropertyValue("--font-code")).toBe('"Fira Code Variable"');
    expect(root.style.getPropertyValue("--text-scale")).toBe("1.15");
    expect(root.style.getPropertyValue("--c-canvas")).toBe("");
    expect([root.dataset.ligatures, root.dataset.wrap]).toEqual(["on", "on"]);
    // The next start applies the same before the first paint.
    const boot = JSON.parse(localStorage.getItem("appearance.boot")!);
    expect(boot.light["--text-scale"]).toBe("1.15");
    expect(boot.data).toMatchObject({ ligatures: "on", wrap: "on" });

    applyAppearance(DEFAULT_APPEARANCE, "light");
    expect(root.getAttribute("style") || "").toBe("");
  });

  it("moves the old default fonts, saved without being chosen, to the new ones", () => {
    localStorage.setItem("appearance", JSON.stringify({ uiFont: "inter", codeFont: "jetbrains", textSize: 110 }));
    expect(loadAppearance()).toMatchObject({ uiFont: "plex", codeFont: "plex", textSize: 110 });
  });

  it("keeps Inter and JetBrains Mono when they are chosen now", () => {
    applyAppearance({ ...DEFAULT_APPEARANCE, uiFont: "inter", codeFont: "jetbrains" }, "light");
    expect(loadAppearance()).toMatchObject({ uiFont: "inter", codeFont: "jetbrains" });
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

describe("sizes", () => {
  it("are only kept when this version offers them", () => {
    localStorage.setItem("appearance", JSON.stringify({ scale: 137, textSize: 200 }));
    expect([loadAppearance().scale, loadAppearance().textSize]).toEqual([100, 100]);
    localStorage.setItem("appearance", JSON.stringify({ scale: 125, textSize: 130 }));
    expect([loadAppearance().scale, loadAppearance().textSize]).toEqual([125, 130]);
    expect(stepZoom(ZOOM_STEPS.at(-1)!, 1)).toBe(ZOOM_STEPS.at(-1));
    expect(stepZoom(ZOOM_STEPS[0]!, -1)).toBe(ZOOM_STEPS[0]);
  });

  // A size written in pixels would not move with Appearance → Text size.
  it("of text are never written in pixels in a component", () => {
    const files = (readdirSync("src", { recursive: true }) as string[]).filter((f) => f.endsWith(".tsx") && !f.includes(".test."));
    expect(files.length).toBeGreaterThan(40);
    const fixed = files.flatMap((f) =>
      (readFileSync(`src/${f}`, "utf8").match(/text-\[[0-9.]+(px|rem)\]|leading-[0-9]+/g) ?? []).map((m) => `${f}: ${m}`),
    );
    expect(fixed).toEqual([]);
  });

  it("all follow the text size", () => {
    const sizes = Object.entries(tailwind.theme.extend.fontSize);
    expect(sizes.map(([name]) => name)).toContain("xs");
    for (const [name, [size, { lineHeight }]] of sizes) {
      expect(size, name).toContain("var(--text-scale");
      expect(lineHeight, name).toContain("var(--text-scale");
    }
  });
});
