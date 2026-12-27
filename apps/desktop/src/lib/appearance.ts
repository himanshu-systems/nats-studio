/**
 * Appearance: colour themes, accent colour, zoom, fonts and text size, how text
 * and times are shown, and motion.
 *
 * Light/dark itself is the `theme` setting (see `theme.tsx`); this is what sits
 * on top of it. A theme is a set of the CSS tokens declared in `index.css`,
 * written onto <html> when it isn't the default one. Kept on this device.
 */
import { useSyncExternalStore } from "react";
import themes from "./themes.json";

export type Mode = "light" | "dark";

/** The colour tokens a theme defines. */
export type Token =
  | "canvas"
  | "surface"
  | "surface-2"
  | "overlay"
  | "border"
  | "border-strong"
  | "content"
  | "muted"
  | "faint"
  | "accent"
  | "accent-hover"
  | "accent-content"
  | "positive"
  | "warning"
  | "danger";

export type Palette = Record<Token, string>;

const WHITE = "#ffffff";
const INK = "#0b1220";

export interface ThemeDef {
  id: string;
  name: string;
  hint: string;
  light: Palette;
  dark: Palette;
}

/**
 * The themes, the default first. Studio's colours must match `:root` and
 * `.dark` in index.css (a test checks it).
 */
export const THEMES: ThemeDef[] = themes;

export const ACCENTS = [
  { id: "blue", name: "Blue", color: "#2581e0" },
  { id: "teal", name: "Teal", color: "#0d9488" },
  { id: "green", name: "Green", color: "#16a34a" },
  { id: "violet", name: "Violet", color: "#7c3aed" },
  { id: "rose", name: "Rose", color: "#e11d48" },
  { id: "amber", name: "Amber", color: "#d97706" },
];

/** Zoom levels of the whole interface, in percent. */
export const ZOOM_STEPS = [80, 90, 100, 110, 125, 150];

/** The next zoom level up or down, staying within the list. */
export function stepZoom(percent: number, by: 1 | -1): number {
  const next = ZOOM_STEPS.indexOf(percent) + by;
  return ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, next))]!;
}

/** Size of all text, in percent of the designed size; the layout stays put. */
export const TEXT_SIZE = { min: 90, max: 130, step: 5 };

/** Fonts shipped with the app (see `fonts.ts`), and the machine's own. */
export const UI_FONTS = [
  { id: "plex", name: "IBM Plex Sans", stack: '"IBM Plex Sans"' },
  { id: "system", name: "System font", stack: "system-ui" },
  { id: "inter", name: "Inter", stack: '"Inter Variable"' },
  { id: "atkinson", name: "Atkinson Hyperlegible", stack: '"Atkinson Hyperlegible"' },
];

export const CODE_FONTS = [
  { id: "plex", name: "IBM Plex Mono", stack: '"IBM Plex Mono"' },
  // Not every webview knows `ui-monospace`, so name what to fall back to.
  { id: "system", name: "System monospace", stack: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" },
  { id: "jetbrains", name: "JetBrains Mono", stack: '"JetBrains Mono Variable"' },
  { id: "fira", name: "Fira Code", stack: '"Fira Code Variable"' },
  { id: "source", name: "Source Code Pro", stack: '"Source Code Pro Variable"' },
];

export const TIME_STYLES = [
  { id: "local", name: "Local time" },
  { id: "ms", name: "With milliseconds" },
  { id: "iso", name: "ISO 8601 (UTC)" },
] as const;
export type TimeStyle = (typeof TIME_STYLES)[number]["id"];

export interface Appearance {
  theme: string;
  /** "theme" (the theme's own), an `ACCENTS` id, or a custom "#rrggbb". */
  accent: string;
  /** Zoom of the whole interface, percent (a `ZOOM_STEPS` value). */
  scale: number;
  /** Size of text only, percent (see `TEXT_SIZE`). */
  textSize: number;
  reduceMotion: boolean;
  uiFont: string;
  codeFont: string;
  /** Draw `->`, `!=` and the like as one glyph, where the code font can. */
  ligatures: boolean;
  /** Wrap long payload lines instead of scrolling sideways. */
  wrap: boolean;
  time: TimeStyle;
  reopenLastPage: boolean;
}

export const DEFAULT_APPEARANCE: Appearance = {
  theme: "studio",
  accent: "theme",
  scale: 100,
  textSize: 100,
  reduceMotion: false,
  uiFont: "plex",
  codeFont: "plex",
  ligatures: false,
  wrap: false,
  time: "local",
  reopenLastPage: false,
};

const STORAGE_KEY = "appearance";
/** What `index.html` applies before the first paint. */
const BOOT_KEY = "appearance.boot";
/** Raised when a default changes, so the old one, saved unasked, doesn't stick. */
const SAVED_VERSION = 2;

const HEX = /^#[0-9a-f]{6}$/i;

/** Read the stored choice, dropping anything this version doesn't know. */
export function loadAppearance(): Appearance {
  let raw: Partial<Appearance> & { version?: number } = {};
  try {
    raw = (JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as typeof raw) ?? {};
  } catch {
    /* unreadable: use the defaults */
  }
  // Before version 2 the default fonts were Inter and JetBrains Mono, and every
  // start saved them, chosen or not. Read those two as "no choice".
  if (raw.version !== SAVED_VERSION) {
    if (raw.uiFont === "inter") delete raw.uiFont;
    if (raw.codeFont === "jetbrains") delete raw.codeFont;
  }
  const accent = String(raw.accent);
  const textSize = Number(raw.textSize);
  return {
    theme: THEMES.some((t) => t.id === raw.theme) ? raw.theme! : DEFAULT_APPEARANCE.theme,
    accent: HEX.test(accent) || ACCENTS.some((a) => a.id === accent) ? accent : "theme",
    scale: ZOOM_STEPS.includes(raw.scale!) ? raw.scale! : DEFAULT_APPEARANCE.scale,
    textSize:
      textSize >= TEXT_SIZE.min && textSize <= TEXT_SIZE.max && textSize % TEXT_SIZE.step === 0
        ? textSize
        : DEFAULT_APPEARANCE.textSize,
    reduceMotion: raw.reduceMotion === true,
    uiFont: UI_FONTS.some((f) => f.id === raw.uiFont) ? raw.uiFont! : DEFAULT_APPEARANCE.uiFont,
    codeFont: CODE_FONTS.some((f) => f.id === raw.codeFont) ? raw.codeFont! : DEFAULT_APPEARANCE.codeFont,
    ligatures: raw.ligatures === true,
    wrap: raw.wrap === true,
    time: TIME_STYLES.some((t) => t.id === raw.time) ? raw.time! : DEFAULT_APPEARANCE.time,
    reopenLastPage: raw.reopenLastPage === true,
  };
}

type Rgb = [number, number, number];

function rgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex(c: Rgb): string {
  return `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
}

/** WCAG relative luminance. */
function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

function mix(a: string, b: string, t: number): string {
  const x = rgb(a);
  const y = rgb(b);
  return toHex(x.map((v, i) => v + (y[i]! - v) * t) as Rgb);
}

/** Hue in degrees, or null for a grey. */
function hue(hex: string): number | null {
  const [r, g, b] = rgb(hex);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d < 24) return null;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

/**
 * Turn any picked colour into an accent that stays readable on this theme:
 * it is darkened (light mode) or lightened (dark mode) until accent text has
 * 4.5:1 contrast on the theme's backgrounds, and the text on an accent button
 * is whichever of white or ink reads better.
 */
export function accentFor(color: string, base: Palette, mode: Mode): Pick<Palette, "accent" | "accent-hover" | "accent-content"> {
  const toward = mode === "light" ? "#000000" : WHITE;
  const readable = (c: string): boolean => contrast(c, base.surface) >= 4.5 && contrast(c, base.canvas) >= 4.5;
  let accent = color;
  for (let t = 0.04; !readable(accent) && t <= 1; t += 0.04) accent = mix(color, toward, t);
  return {
    accent,
    "accent-hover": mix(accent, toward, 0.14),
    // Black is the fallback: white or black always reaches 4.5:1 on any colour.
    "accent-content": [WHITE, INK].find((c) => contrast(c, accent) >= 4.5) ?? "#000000",
  };
}

/** The colours in effect for a choice, in one mode. */
export function paletteFor(appearance: Appearance, mode: Mode): Palette {
  const theme = THEMES.find((t) => t.id === appearance.theme) ?? THEMES[0]!;
  const base = theme[mode];
  if (appearance.accent === "theme") return base;
  const color = ACCENTS.find((a) => a.id === appearance.accent)?.color ?? appearance.accent;
  return { ...base, ...accentFor(color, base, mode) };
}

const triplet = (hex: string): string => rgb(hex).join(" ");

/** Fonts and text size, where they differ from what the stylesheet sets. */
function textVars(appearance: Appearance): Record<string, string> {
  const vars: Record<string, string> = {};
  const ui = UI_FONTS.find((f) => f.id === appearance.uiFont);
  if (ui && ui.id !== DEFAULT_APPEARANCE.uiFont) vars["--font-ui"] = ui.stack;
  // Inter needs these to tell l, I and 1 apart. Other fonts read the codes differently.
  if (ui?.id === "inter") vars["--font-features"] = '"cv02", "cv03", "cv04", "ss01"';
  const code = CODE_FONTS.find((f) => f.id === appearance.codeFont);
  if (code && code.id !== DEFAULT_APPEARANCE.codeFont) vars["--font-code"] = code.stack;
  if (appearance.textSize !== 100) vars["--text-scale"] = String(appearance.textSize / 100);
  return vars;
}

/** Switches the stylesheet reads as `data-` attributes on <html>. */
function rootData(appearance: Appearance): Record<string, string> {
  return {
    motion: appearance.reduceMotion ? "reduced" : "",
    ligatures: appearance.ligatures ? "on" : "",
    wrap: appearance.wrap ? "on" : "",
  };
}

/**
 * The CSS properties to set on <html>. Empty for the defaults, which leaves the
 * stylesheet in charge.
 */
export function cssVars(appearance: Appearance, mode: Mode): Record<string, string> {
  const vars = textVars(appearance);
  if (appearance.theme === "studio" && appearance.accent === "theme") return vars;
  const colors = paletteFor(appearance, mode);
  for (const [token, value] of Object.entries(colors)) vars[`--c-${token}`] = triplet(value);
  // Charts draw "out" in teal; keep it apart from a green or teal accent.
  const h = hue(colors.accent);
  if (h !== null && h > 90 && h < 200) vars["--c-series-out"] = triplet(mode === "light" ? "#8b5cf6" : "#a78bfa");
  return vars;
}

const MANAGED = [
  ...Object.keys(THEMES[0]!.light).map((t) => `--c-${t}`),
  "--c-series-out",
  "--font-ui",
  "--font-features",
  "--font-code",
  "--text-scale",
];

const listeners = new Set<() => void>();

/** Put a choice into effect and remember it. */
export function applyAppearance(appearance: Appearance, mode: Mode): void {
  const root = document.documentElement;
  for (const name of MANAGED) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(cssVars(appearance, mode))) root.style.setProperty(name, value);
  const data = rootData(appearance);
  Object.assign(root.dataset, data);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...appearance, version: SAVED_VERSION }));
    localStorage.setItem(
      BOOT_KEY,
      JSON.stringify({ light: cssVars(appearance, "light"), dark: cssVars(appearance, "dark"), data }),
    );
  } catch {
    /* storage unavailable — the choice lasts for this session */
  }
  listeners.forEach((changed) => changed());
}

const subscribe = (changed: () => void): (() => void) => {
  listeners.add(changed);
  return () => listeners.delete(changed);
};

/** How times are written, for whatever shows them. */
export function useTimeStyle(): TimeStyle {
  return useSyncExternalStore(subscribe, () => loadAppearance().time);
}

/** The chosen text size as a factor, for layout measured in pixels. */
export function useTextScale(): number {
  return useSyncExternalStore(subscribe, () => loadAppearance().textSize / 100);
}
