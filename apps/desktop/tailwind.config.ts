import type { Config } from "tailwindcss";

/** Map a CSS custom property (RGB triplet) to a Tailwind color with alpha support. */
const token = (name: string): string => `rgb(var(${name}) / <alpha-value>)`;

/** A text size, in rem, that follows Appearance → Text size. */
const size = (font: number, line: number): [string, { lineHeight: string }] => [
  `calc(${font}rem * var(--text-scale, 1))`,
  { lineHeight: `calc(${line}rem * var(--text-scale, 1))` },
];

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      // Every size in use. Don't write `text-[11px]`: it would ignore Text size.
      fontSize: {
        "2xs": size(0.6875, 0.9375),
        xs: size(0.75, 1),
        code: size(0.8125, 1.125),
        sm: size(0.875, 1.25),
        base: size(1, 1.5),
        lg: size(1.125, 1.75),
        xl: size(1.25, 1.75),
        "2xl": size(1.5, 2),
        "3xl": size(1.875, 2.25),
      },
      colors: {
        // Semantic surface / text tokens — resolved from CSS vars per theme.
        canvas: token("--c-canvas"),
        surface: token("--c-surface"),
        "surface-2": token("--c-surface-2"),
        overlay: token("--c-overlay"),
        border: token("--c-border"),
        "border-strong": token("--c-border-strong"),
        content: token("--c-content"),
        muted: token("--c-muted"),
        faint: token("--c-faint"),
        accent: token("--c-accent"),
        "accent-hover": token("--c-accent-hover"),
        "accent-content": token("--c-accent-content"),
        positive: token("--c-positive"),
        warning: token("--c-warning"),
        danger: token("--c-danger"),
      },
      // Appearance picks the first of each; the rest cover missing glyphs.
      fontFamily: {
        sans: ["var(--font-ui)", '"Segoe UI"', "system-ui", "-apple-system", "sans-serif"],
        mono: ["var(--font-code)", "ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "monospace"],
      },
      // Corners say what a thing is: controls a little, floating layers more.
      borderRadius: { md: "5px", lg: "6px", xl: "8px", "2xl": "8px" },
      // Only what floats casts a shadow.
      boxShadow: {
        pop: "0 10px 34px rgb(2 6 23 / 0.16)",
      },
      keyframes: {
        "fade-in": {
          from: { opacity: "0", transform: "translateY(2px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        "fade-out": { from: { opacity: "1" }, to: { opacity: "0" } },
        "slide-in": { from: { transform: "translateX(100%)" }, to: { transform: "translateX(0)" } },
        "slide-out": { from: { transform: "translateX(0)" }, to: { transform: "translateX(100%)" } },
        // A quarter-width bar crossing its track, for a size not yet known.
        travel: { from: { transform: "translateX(-100%)" }, to: { transform: "translateX(400%)" } },
      },
      // The slide times match `SLIDE_MS` in `components/Drawer.tsx`.
      animation: {
        "fade-in": "fade-in 0.16s ease-out",
        "fade-out": "fade-out 0.18s ease-in forwards",
        "slide-in": "slide-in 0.18s ease-out",
        "slide-out": "slide-out 0.18s ease-in forwards",
        travel: "travel 1.3s linear infinite",
      },
    },
  },
  plugins: [],
} satisfies Config;
