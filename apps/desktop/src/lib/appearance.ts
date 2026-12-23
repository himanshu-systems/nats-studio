/**
 * Appearance: colour themes, accent colour, interface size and motion.
 *
 * Light/dark itself is the `theme` setting (see `theme.tsx`); this is what sits
 * on top of it. A theme is a set of the CSS tokens declared in `index.css`,
 * written onto <html> when it isn't the default one. Kept on this device.
 */

export type Mode = "light" | "dark";

/** The colour tokens a theme defines, in the order they appear in each palette. */
const NEUTRALS = [
  "canvas",
  "surface",
  "surface-2",
  "overlay",
  "border",
  "border-strong",
  "content",
  "muted",
  "faint",
] as const;

export type Token =
  | (typeof NEUTRALS)[number]
  | "accent"
  | "accent-hover"
  | "accent-content"
  | "positive"
  | "warning"
  | "danger";

export type Palette = Record<Token, string>;

/** `c` holds the neutrals in `NEUTRALS` order. */
function palette(c: string[], accent: string, hover: string, on: string, status: string[]): Palette {
  const out = {} as Palette;
  NEUTRALS.forEach((token, i) => (out[token] = c[i]!));
  out.accent = accent;
  out["accent-hover"] = hover;
  out["accent-content"] = on;
  [out.positive, out.warning, out.danger] = status as [string, string, string];
  return out;
}

const LIGHT_STATUS = ["#16a060", "#ca8a04", "#d83e3e"];
const DARK_STATUS = ["#2ec896", "#e8b43c", "#f06e6e"];
const WHITE = "#ffffff";
const INK = "#0b1220";

export interface ThemeDef {
  id: string;
  name: string;
  hint: string;
  light: Palette;
  dark: Palette;
}

export const THEMES: ThemeDef[] = [
  {
    id: "studio",
    name: "Studio",
    hint: "The default",
    // Must match `:root` and `.dark` in index.css (a test checks it).
    light: palette(
      ["#f6f7fa", "#ffffff", "#f0f2f6", "#ffffff", "#e2e6ec", "#cad1db", "#11161e", "#5a6472", "#8c95a2"],
      "#2581e0", "#1a70c9", WHITE, LIGHT_STATUS,
    ),
    dark: palette(
      ["#0d121c", "#151c2a", "#1c2536", "#192131", "#252f41", "#36435a", "#e4eaf2", "#8d97a8", "#606b7d"],
      "#3c9cf5", "#5aaefa", WHITE, DARK_STATUS,
    ),
  },
  {
    id: "graphite",
    name: "Graphite",
    hint: "Neutral grey",
    light: palette(
      ["#f5f5f6", "#ffffff", "#eeeef0", "#ffffff", "#e2e2e5", "#cbcbd1", "#18181b", "#5b5b66", "#8e8e99"],
      "#3f63cc", "#3453b0", WHITE, LIGHT_STATUS,
    ),
    dark: palette(
      ["#111113", "#19191c", "#222226", "#1f1f23", "#2e2e33", "#414148", "#ededef", "#9a9aa5", "#6c6c76"],
      "#7c9cff", "#9ab3ff", INK, DARK_STATUS,
    ),
  },
  {
    id: "midnight",
    name: "Midnight",
    hint: "True black",
    light: palette(
      ["#ffffff", "#ffffff", "#f3f4f6", "#ffffff", "#e5e7eb", "#d1d5db", "#0a0a0a", "#525760", "#868b94"],
      "#2563eb", "#1d4ed8", WHITE, LIGHT_STATUS,
    ),
    dark: palette(
      ["#000000", "#0a0a0c", "#141418", "#101014", "#232329", "#35353e", "#ecedf0", "#979aa5", "#666974"],
      "#5b8cff", "#7da5ff", INK, DARK_STATUS,
    ),
  },
  {
    id: "ocean",
    name: "Ocean",
    hint: "Deep teal",
    light: palette(
      ["#f2f8fa", "#ffffff", "#e7f1f4", "#ffffff", "#d6e6ec", "#bad3dc", "#0c2029", "#4a6672", "#7e98a3"],
      "#0b7490", "#096178", WHITE, LIGHT_STATUS,
    ),
    dark: palette(
      ["#071a22", "#0c2530", "#12313e", "#0f2c38", "#1b3f4e", "#2a586b", "#ddf0f5", "#89aab6", "#5a7c89"],
      "#2bc4e0", "#56d3ea", INK, DARK_STATUS,
    ),
  },
  {
    id: "forest",
    name: "Forest",
    hint: "Calm green",
    light: palette(
      ["#f4f8f4", "#ffffff", "#eaf1ea", "#ffffff", "#dae6da", "#c0d2c1", "#12201a", "#52665a", "#859a8c"],
      "#1c7248", "#165d3a", WHITE, LIGHT_STATUS,
    ),
    dark: palette(
      ["#0c1611", "#12201a", "#192b23", "#162720", "#23382e", "#325043", "#e0efe6", "#8faa9c", "#62796d"],
      "#46c98b", "#6bd7a4", INK, DARK_STATUS,
    ),
  },
  {
    id: "plum",
    name: "Plum",
    hint: "Soft purple",
    light: palette(
      ["#f8f5fb", "#ffffff", "#f1ebf7", "#ffffff", "#e7ddf0", "#d3c4e2", "#1d1428", "#62566f", "#948aa1"],
      "#7c3aed", "#6d28d9", WHITE, LIGHT_STATUS,
    ),
    dark: palette(
      ["#140f1e", "#1d1630", "#271e3f", "#221a37", "#34284f", "#4a3a6e", "#ebe4f7", "#a598be", "#746990"],
      "#b08cff", "#c4a8ff", INK, DARK_STATUS,
    ),
  },
  {
    id: "sand",
    name: "Sand",
    hint: "Warm paper",
    light: palette(
      ["#f7f2e8", "#fffcf5", "#efe8d9", "#fffcf5", "#e4dac6", "#cfc2a8", "#2b2419", "#6b604e", "#998d78"],
      "#9a4a08", "#7f3d07", WHITE, LIGHT_STATUS,
    ),
    dark: palette(
      ["#1a1611", "#231e17", "#2d271e", "#29231b", "#3b3327", "#534838", "#f0e7d6", "#b0a28a", "#7d715d"],
      "#e9a23b", "#f0b660", INK, DARK_STATUS,
    ),
  },
  {
    id: "contrast",
    name: "High contrast",
    hint: "Easiest to read",
    light: palette(
      ["#ffffff", "#ffffff", "#f2f2f2", "#ffffff", "#767676", "#333333", "#000000", "#262626", "#4d4d4d"],
      "#0047b3", "#00368a", WHITE, ["#006b3c", "#7a4f00", "#b00020"],
    ),
    dark: palette(
      ["#000000", "#000000", "#141414", "#0a0a0a", "#8c8c8c", "#d0d0d0", "#ffffff", "#e0e0e0", "#b0b0b0"],
      "#6cb2ff", "#99caff", "#000000", ["#4ee3a0", "#ffd24d", "#ff8a8a"],
    ),
  },
];

export const ACCENTS = [
  { id: "blue", name: "Blue", color: "#2581e0" },
  { id: "teal", name: "Teal", color: "#0d9488" },
  { id: "green", name: "Green", color: "#16a34a" },
  { id: "violet", name: "Violet", color: "#7c3aed" },
  { id: "rose", name: "Rose", color: "#e11d48" },
  { id: "amber", name: "Amber", color: "#d97706" },
];

export const SCALES = [
  { percent: 90, name: "Compact" },
  { percent: 100, name: "Default" },
  { percent: 110, name: "Large" },
  { percent: 125, name: "Larger" },
];

export interface Appearance {
  theme: string;
  /** "theme" (the theme's own), an `ACCENTS` id, or a custom "#rrggbb". */
  accent: string;
  scale: number;
  reduceMotion: boolean;
}

export const DEFAULT_APPEARANCE: Appearance = {
  theme: "studio",
  accent: "theme",
  scale: 100,
  reduceMotion: false,
};

const STORAGE_KEY = "appearance";
/** What `index.html` applies before the first paint. */
const BOOT_KEY = "appearance.boot";

const HEX = /^#[0-9a-f]{6}$/i;

/** Read the stored choice, dropping anything this version doesn't know. */
export function loadAppearance(): Appearance {
  let raw: Partial<Appearance> = {};
  try {
    raw = (JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Partial<Appearance>) ?? {};
  } catch {
    /* unreadable: use the defaults */
  }
  const accent = String(raw.accent);
  return {
    theme: THEMES.some((t) => t.id === raw.theme) ? raw.theme! : DEFAULT_APPEARANCE.theme,
    accent: HEX.test(accent) || ACCENTS.some((a) => a.id === accent) ? accent : "theme",
    scale: SCALES.some((s) => s.percent === raw.scale) ? raw.scale! : DEFAULT_APPEARANCE.scale,
    reduceMotion: raw.reduceMotion === true,
  };
}

type Rgb = [number, number, number];

function rgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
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

/**
 * The CSS properties to set on <html>. Empty for the default theme and accent,
 * which leaves the stylesheet in charge.
 */
export function cssVars(appearance: Appearance, mode: Mode): Record<string, string> {
  if (appearance.theme === "studio" && appearance.accent === "theme") return {};
  const colors = paletteFor(appearance, mode);
  const vars: Record<string, string> = {};
  for (const [token, value] of Object.entries(colors)) vars[`--c-${token}`] = triplet(value);
  // Charts draw "out" in teal; keep it apart from a green or teal accent.
  const h = hue(colors.accent);
  if (h !== null && h > 90 && h < 200) vars["--c-series-out"] = triplet(mode === "light" ? "#8b5cf6" : "#a78bfa");
  return vars;
}

const MANAGED = [...Object.keys(THEMES[0]!.light).map((t) => `--c-${t}`), "--c-series-out"];

/** Put a choice into effect and remember it. */
export function applyAppearance(appearance: Appearance, mode: Mode): void {
  const root = document.documentElement;
  for (const name of MANAGED) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(cssVars(appearance, mode))) root.style.setProperty(name, value);
  root.dataset.motion = appearance.reduceMotion ? "reduced" : "";
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(appearance));
    localStorage.setItem(
      BOOT_KEY,
      JSON.stringify({
        light: cssVars(appearance, "light"),
        dark: cssVars(appearance, "dark"),
        motion: root.dataset.motion,
      }),
    );
  } catch {
    /* storage unavailable — the choice lasts for this session */
  }
}
