import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ThemePreference } from "@bindings";
import { ACCENTS, paletteFor, SCALES, THEMES, type Appearance, type Palette } from "../lib/appearance";
import { useTheme } from "../lib/theme";
import { Button, cx, IconButton } from "./ui";

const MODES = [
  { value: ThemePreference.System, name: "System" },
  { value: ThemePreference.Light, name: "Light" },
  { value: ThemePreference.Dark, name: "Dark" },
];

/**
 * The Appearance panel. Slides over the right edge without dimming the app, so
 * every change can be seen as it's made. Escape or the close button dismisses it.
 */
export function AppearancePanel({ onClose }: { onClose: () => void }): JSX.Element {
  const { pref, resolved, setPref, appearance, setAppearance, resetAppearance } = useTheme();
  const panelRef = useRef<HTMLElement>(null);
  const custom = appearance.accent.startsWith("#") ? appearance.accent : null;

  useEffect(() => {
    panelRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  /** What a theme or accent would look like with the other choices kept. */
  const preview = (change: Partial<Appearance>): Palette => paletteFor({ ...appearance, ...change }, resolved);

  return createPortal(
    <>
      <div aria-hidden className="fixed inset-0 z-40" onClick={onClose} />
      <aside
        ref={panelRef}
        role="dialog"
        aria-label="Appearance"
        className="fixed bottom-0 right-0 top-0 z-50 flex w-[min(24rem,100vw)] animate-fade-in flex-col border-l border-border bg-surface shadow-pop"
      >
        <header className="flex items-center gap-3 border-b border-border px-5 py-4">
          <h2 className="min-w-0 flex-1 text-lg font-semibold text-content">Appearance</h2>
          <IconButton icon="x" label="Close appearance" onClick={onClose} />
        </header>

        <div className="flex-1 space-y-6 overflow-auto px-5 py-5 text-sm">
          <Group title="Mode">
            <div className="grid grid-cols-3 gap-2">
              {MODES.map((m) => (
                <Choice key={m.value} group="mode" checked={pref === m.value} onSelect={() => setPref(m.value)}>
                  <span className="block py-1.5 text-center">{m.name}</span>
                </Choice>
              ))}
            </div>
          </Group>

          <Group title="Theme">
            <div className="grid grid-cols-2 gap-2">
              {THEMES.map((t) => (
                <Choice
                  key={t.id}
                  group="theme"
                  label={t.name}
                  checked={appearance.theme === t.id}
                  onSelect={() => setAppearance({ theme: t.id })}
                >
                  <Swatch colors={preview({ theme: t.id })} />
                  <span className="block px-1 pt-1.5 font-medium text-content">{t.name}</span>
                  <span className="block px-1 pb-0.5 text-xs text-muted">{t.hint}</span>
                </Choice>
              ))}
            </div>
          </Group>

          <Group title="Accent colour">
            <div className="flex flex-wrap items-center gap-2">
              {[{ id: "theme", name: "Theme colour" }, ...ACCENTS].map((a) => (
                <label key={a.id} title={a.name} className="cursor-pointer">
                  <input
                    type="radio"
                    name="accent"
                    aria-label={a.name}
                    className="peer sr-only"
                    checked={appearance.accent === a.id}
                    onChange={() => setAppearance({ accent: a.id })}
                  />
                  <span
                    className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-surface text-[10px] font-bold ring-offset-0 peer-checked:ring-2 peer-checked:ring-content peer-focus-visible:ring-2 peer-focus-visible:ring-accent"
                    style={{
                      background: preview({ accent: a.id }).accent,
                      color: preview({ accent: a.id })["accent-content"],
                    }}
                  >
                    {a.id === "theme" ? "A" : ""}
                  </span>
                </label>
              ))}
              <label
                title="Custom colour"
                className={cx(
                  "flex h-8 cursor-pointer items-center gap-2 rounded-full border border-border px-2.5 text-xs text-muted hover:bg-surface-2",
                  custom && "border-content text-content",
                )}
              >
                <input
                  type="color"
                  aria-label="Custom accent colour"
                  className="h-4 w-4 cursor-pointer rounded border-0 bg-transparent p-0"
                  value={custom ?? paletteFor(appearance, resolved).accent}
                  onChange={(e) => setAppearance({ accent: e.target.value })}
                />
                Custom
              </label>
            </div>
            <p className="mt-2 text-xs text-muted">Colours are adjusted where needed so text stays readable.</p>
          </Group>

          <Group title="Interface size">
            <div className="grid grid-cols-4 gap-2">
              {SCALES.map((s) => (
                <Choice
                  key={s.percent}
                  group="scale"
                  label={s.name}
                  checked={appearance.scale === s.percent}
                  onSelect={() => setAppearance({ scale: s.percent })}
                >
                  <span className="block py-1 text-center">
                    <span className="block text-xs font-medium">{s.name}</span>
                    <span className="block text-[11px] text-muted">{s.percent}%</span>
                  </span>
                </Choice>
              ))}
            </div>
          </Group>

          <div className="flex items-center justify-between gap-3">
            <div>
              <label htmlFor="reduce-motion" className="block cursor-pointer font-medium text-content">
                Reduce motion
              </label>
              <p id="reduce-motion-hint" className="text-xs text-muted">
                Turn off page fades and sliding panels.
              </p>
            </div>
            <input
              id="reduce-motion"
              type="checkbox"
              aria-describedby="reduce-motion-hint"
              className="h-4 w-4 cursor-pointer accent-[rgb(var(--c-accent))]"
              checked={appearance.reduceMotion}
              onChange={(e) => setAppearance({ reduceMotion: e.target.checked })}
            />
          </div>
        </div>

        <footer className="border-t border-border px-5 py-3">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              resetAppearance();
              setPref(ThemePreference.System);
            }}
          >
            Reset to defaults
          </Button>
        </footer>
      </aside>
    </>,
    document.body,
  );
}

function Group({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  return (
    <fieldset>
      <legend className="mb-2 font-semibold text-content">{title}</legend>
      {children}
    </fieldset>
  );
}

/** A radio button drawn as a card; arrow keys move between cards of a group. */
function Choice({
  group,
  label,
  checked,
  onSelect,
  children,
}: {
  group: string;
  label?: string;
  checked: boolean;
  onSelect: () => void;
  children: ReactNode;
}): JSX.Element {
  return (
    <label className="cursor-pointer">
      <input type="radio" name={group} aria-label={label} className="peer sr-only" checked={checked} onChange={onSelect} />
      <span className="block h-full rounded-lg border border-border p-1 text-content transition-colors hover:bg-surface-2 peer-checked:border-accent peer-checked:ring-1 peer-checked:ring-accent peer-focus-visible:ring-2 peer-focus-visible:ring-accent">
        {children}
      </span>
    </label>
  );
}

/** A tiny picture of the app in a palette: sidebar, a panel, text and a button. */
function Swatch({ colors }: { colors: Palette }): JSX.Element {
  return (
    <span aria-hidden className="flex h-14 gap-1 overflow-hidden rounded-md p-1" style={{ background: colors.canvas }}>
      <span className="w-6 rounded-sm" style={{ background: colors.surface, border: `1px solid ${colors.border}` }} />
      <span
        className="flex flex-1 flex-col justify-between rounded-sm p-1.5"
        style={{ background: colors.surface, border: `1px solid ${colors.border}` }}
      >
        <span className="h-1 w-3/4 rounded-full" style={{ background: colors.content }} />
        <span className="h-1 w-1/2 rounded-full" style={{ background: colors.muted }} />
        <span className="h-2.5 w-8 rounded-sm" style={{ background: colors.accent }} />
      </span>
    </span>
  );
}
