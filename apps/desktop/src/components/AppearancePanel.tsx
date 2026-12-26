import { useState, type KeyboardEvent, type ReactNode } from "react";
import { ThemePreference } from "@bindings";
import {
  ACCENTS,
  CODE_FONTS,
  paletteFor,
  stepZoom,
  TEXT_SIZE,
  THEMES,
  TIME_STYLES,
  UI_FONTS,
  ZOOM_STEPS,
  type Appearance,
  type Palette,
} from "../lib/appearance";
import { MOD_KEY } from "../lib/shortcuts";
import { useTheme } from "../lib/theme";
import { fmtClock } from "../lib/time";
import { useUiStore } from "../lib/uiStore";
import { Drawer } from "./Drawer";
import { Icon } from "./Icon";
import { Select } from "./Select";
import { Button, cx, IconButton } from "./ui";

const TABS = [
  { id: "theme", name: "Theme", icon: "palette" },
  { id: "text", name: "Text", icon: "pencil" },
  { id: "layout", name: "Layout", icon: "panel-left" },
] as const;
type Tab = (typeof TABS)[number]["id"];

const MODES = [
  { value: ThemePreference.System, name: "System", icon: "display" },
  { value: ThemePreference.Light, name: "Light", icon: "sun" },
  { value: ThemePreference.Dark, name: "Dark", icon: "moon" },
];

/**
 * The Appearance panel: colours, text and layout. It doesn't dim the app, so
 * every change can be seen as it's made.
 */
export function AppearancePanel({ open = true, onClose }: { open?: boolean; onClose: () => void }): JSX.Element {
  const { setPref, resetAppearance } = useTheme();
  const [tab, setTab] = useState<Tab>("theme");

  return (
    <Drawer
      open={open}
      onClose={onClose}
      label="Appearance"
      closeLabel="Close appearance"
      title={
        <>
          <h2 className="text-base font-semibold text-content">Appearance</h2>
          <p className="text-xs text-muted">Changes apply at once and are kept on this computer.</p>
        </>
      }
      footer={
        <>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              resetAppearance();
              setPref(ThemePreference.System);
            }}
          >
            Reset to defaults
          </Button>
          <Button size="sm" onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      <Tabs value={tab} onChange={setTab} />
      <div id={`appearance-${tab}`} role="tabpanel" aria-label={tab} className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <div className="space-y-6">
          {tab === "theme" && <ThemeTab />}
          {tab === "text" && <TextTab />}
          {tab === "layout" && <LayoutTab />}
        </div>
      </div>
    </Drawer>
  );
}

const ARROWS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 };

function Tabs({ value, onChange }: { value: Tab; onChange: (tab: Tab) => void }): JSX.Element {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const by = ARROWS[e.key];
    if (by === undefined) return;
    e.preventDefault();
    const next = TABS[(TABS.findIndex((t) => t.id === value) + by + TABS.length) % TABS.length]!;
    onChange(next.id);
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${next.id}"]`)?.focus();
  };
  return (
    <div role="tablist" aria-label="Appearance sections" onKeyDown={onKeyDown} className="flex gap-1 border-b border-border px-4">
      {TABS.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          data-tab={t.id}
          aria-selected={value === t.id}
          aria-controls={`appearance-${t.id}`}
          tabIndex={value === t.id ? 0 : -1}
          onClick={() => onChange(t.id)}
          className={cx(
            "-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-medium transition-colors focus:outline-none focus-visible:bg-surface-2",
            value === t.id ? "border-accent text-content" : "border-transparent text-muted hover:text-content",
          )}
        >
          <Icon name={t.icon} size={15} />
          {t.name}
        </button>
      ))}
    </div>
  );
}

function ThemeTab(): JSX.Element {
  const { pref, resolved, setPref, appearance, setAppearance } = useTheme();
  const custom = appearance.accent.startsWith("#") ? appearance.accent : null;
  /** What a theme or accent would look like with the other choices kept. */
  const preview = (change: Partial<Appearance>): Palette => paletteFor({ ...appearance, ...change }, resolved);

  return (
    <>
      <Group title="Mode">
        <div className="grid grid-cols-3 gap-1 rounded-lg bg-surface-2 p-1">
          {MODES.map((m) => (
            <label key={m.value} className="cursor-pointer">
              <input type="radio" name="mode" className="peer sr-only" checked={pref === m.value} onChange={() => setPref(m.value)} />
              <span className="flex items-center justify-center gap-1.5 rounded-md py-1.5 text-sm text-muted transition-colors hover:text-content peer-checked:bg-surface peer-checked:font-medium peer-checked:text-content peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-accent">
                <Icon name={m.icon} size={15} />
                {m.name}
              </span>
            </label>
          ))}
        </div>
      </Group>

      <Group title="Theme">
        <div className="grid grid-cols-4 gap-2">
          {THEMES.map((t) => (
            <Choice
              key={t.id}
              group="theme"
              label={t.name}
              title={t.hint}
              checked={appearance.theme === t.id}
              onSelect={() => setAppearance({ theme: t.id })}
            >
              <Swatch colors={preview({ theme: t.id })} />
              <span className="block px-0.5 pb-0.5 pt-1.5 text-center text-xs font-medium text-content">{t.name}</span>
            </Choice>
          ))}
        </div>
      </Group>

      <Group title="Accent colour">
        <div className="flex flex-wrap items-center gap-2.5">
          {[{ id: "theme", name: "Theme colour" }, ...ACCENTS].map((a) => {
            const colors = preview({ accent: a.id });
            const checked = appearance.accent === a.id;
            return (
              <label key={a.id} title={a.name} className="cursor-pointer">
                <input
                  type="radio"
                  name="accent"
                  aria-label={a.name}
                  className="peer sr-only"
                  checked={checked}
                  onChange={() => setAppearance({ accent: a.id })}
                />
                <span
                  className={cx(
                    "flex h-8 items-center justify-center gap-1 rounded-full ring-offset-2 ring-offset-surface peer-checked:ring-2 peer-checked:ring-content peer-focus-visible:ring-2 peer-focus-visible:ring-accent",
                    a.id === "theme" ? "px-3 text-xs font-medium" : "w-8",
                  )}
                  style={{ background: colors.accent, color: colors["accent-content"] }}
                >
                  {checked && <Icon name="check" size={14} />}
                  {a.id === "theme" && "Theme"}
                </span>
              </label>
            );
          })}
          <label
            title="Custom colour"
            className={cx(
              "flex h-8 cursor-pointer items-center gap-2 rounded-full border border-border px-3 text-xs text-muted hover:bg-surface-2",
              custom && "border-content font-medium text-content",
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
        <p className="mt-2.5 text-xs text-muted">Colours are adjusted where needed so text stays readable.</p>
      </Group>
    </>
  );
}

const UI_FONT_OPTIONS = UI_FONTS.map((f) => ({ value: f.id, label: f.name, style: { fontFamily: f.stack } }));
const CODE_FONT_OPTIONS = CODE_FONTS.map((f) => ({ value: f.id, label: f.name, hint: "0O 1lI {} ->", style: { fontFamily: f.stack } }));

function TextTab(): JSX.Element {
  const { appearance, setAppearance } = useTheme();
  return (
    <>
      <Group title="Text size" aside={`${appearance.textSize}%`}>
        <div className="flex items-center gap-3 text-muted">
          {/* The two ends of the scale, drawn at fixed sizes on purpose. */}
          <span aria-hidden style={{ fontSize: 12 }}>
            A
          </span>
          <input
            type="range"
            aria-label="Text size"
            aria-valuetext={`${appearance.textSize}%`}
            min={TEXT_SIZE.min}
            max={TEXT_SIZE.max}
            step={TEXT_SIZE.step}
            value={appearance.textSize}
            onChange={(e) => setAppearance({ textSize: Number(e.target.value) })}
            className="h-5 min-w-0 flex-1 cursor-pointer"
          />
          <span aria-hidden style={{ fontSize: 20 }}>
            A
          </span>
        </div>
        <p className="mt-1.5 text-xs text-muted">All text in the app: menus, tables, subjects, payloads and editors.</p>
      </Group>

      <div className="rounded-xl border border-border bg-canvas p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold text-content">Orders</span>
          <span className="rounded-full border border-positive/25 bg-positive/10 px-2 py-0.5 text-2xs font-medium text-positive">
            Connected
          </span>
        </div>
        <p className="text-xs text-muted">130 messages in 3 subjects</p>
        <pre
          aria-label="Text preview"
          className="mt-2 overflow-x-auto rounded-lg border border-border bg-surface p-2.5 font-mono text-xs leading-relaxed text-content"
        >
          {'shop.order.created -> 3 consumers\n{"id": 1042, "total": 42.5, "paid": true}\nage >= 5s && status != 200  0O 1lI'}
        </pre>
      </div>

      <Group title="Interface font">
        <Select
          label="Interface font"
          className="w-full"
          searchable={false}
          value={appearance.uiFont}
          options={UI_FONT_OPTIONS}
          onChange={(uiFont) => setAppearance({ uiFont })}
        />
      </Group>

      <Group title="Code font">
        <Select
          label="Code font"
          className="w-full"
          searchable={false}
          value={appearance.codeFont}
          options={CODE_FONT_OPTIONS}
          onChange={(codeFont) => setAppearance({ codeFont })}
        />
        <p className="mt-1.5 text-xs text-muted">For subjects, keys and payloads.</p>
      </Group>

      <Toggle
        id="ligatures"
        label="Font ligatures"
        hint={
          <>
            Draw pairs such as <code className="font-mono">-&gt;</code> and <code className="font-mono">!=</code> as one symbol, where the
            code font can.
          </>
        }
        checked={appearance.ligatures}
        onChange={(ligatures) => setAppearance({ ligatures })}
      />
      <Toggle
        id="wrap"
        label="Wrap long lines"
        hint="Fold long payload lines instead of scrolling sideways."
        checked={appearance.wrap}
        onChange={(wrap) => setAppearance({ wrap })}
      />
    </>
  );
}

function LayoutTab(): JSX.Element {
  const { appearance, setAppearance } = useTheme();
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  const setCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  // The moment shown beside each time style.
  const [opened] = useState(() => new Date());

  return (
    <>
      <Group title="Zoom">
        <div className="flex items-center gap-3">
          <div className="flex items-center rounded-lg border border-border">
            <IconButton
              icon="minus"
              label="Zoom out"
              disabled={appearance.scale === ZOOM_STEPS[0]}
              onClick={() => setAppearance({ scale: stepZoom(appearance.scale, -1) })}
              className="disabled:opacity-40"
            />
            <output aria-label="Zoom level" className="w-16 text-center text-sm font-medium tabular-nums text-content">
              {appearance.scale}%
            </output>
            <IconButton
              icon="plus"
              label="Zoom in"
              disabled={appearance.scale === ZOOM_STEPS.at(-1)}
              onClick={() => setAppearance({ scale: stepZoom(appearance.scale, 1) })}
              className="disabled:opacity-40"
            />
          </div>
          {appearance.scale !== 100 && (
            <Button variant="ghost" size="sm" onClick={() => setAppearance({ scale: 100 })}>
              Actual size
            </Button>
          )}
        </div>
        <p className="mt-1.5 text-xs text-muted">
          Makes everything bigger or smaller, icons and spacing included. Also {MOD_KEY}+Plus, {MOD_KEY}+Minus and {MOD_KEY}+0.
        </p>
      </Group>

      <Toggle
        id="compact-sidebar"
        label="Compact sidebar"
        hint={`Show only icons on the left. Also ${MOD_KEY}+B, or drag the sidebar's edge.`}
        checked={collapsed}
        onChange={setCollapsed}
      />

      <Group title="Times">
        <div className="space-y-2">
          {TIME_STYLES.map((t) => (
            <Choice key={t.id} group="time" label={t.name} checked={appearance.time === t.id} onSelect={() => setAppearance({ time: t.id })}>
              <span className="flex items-baseline justify-between gap-3 px-1.5 py-1">
                <span className="text-sm">{t.name}</span>
                <span className="text-xs tabular-nums text-muted">{fmtClock(opened, t.id)}</span>
              </span>
            </Choice>
          ))}
        </div>
      </Group>

      <Toggle
        id="reopen"
        label="Reopen the last page"
        hint="Start where you left off instead of on Overview."
        checked={appearance.reopenLastPage}
        onChange={(reopenLastPage) => setAppearance({ reopenLastPage })}
      />
      <Toggle
        id="reduce-motion"
        label="Reduce motion"
        hint="Turn off page fades and sliding panels."
        checked={appearance.reduceMotion}
        onChange={(reduceMotion) => setAppearance({ reduceMotion })}
      />
    </>
  );
}

function Group({ title, aside, children }: { title: string; aside?: string; children: ReactNode }): JSX.Element {
  return (
    // A fieldset is otherwise as wide as its widest line, and pushes the panel sideways.
    <fieldset className="min-w-0">
      <legend className="mb-2 flex w-full items-baseline justify-between gap-3 text-sm font-semibold text-content">
        {title}
        {aside && <span className="text-xs font-medium tabular-nums text-muted">{aside}</span>}
      </legend>
      {children}
    </fieldset>
  );
}

/** An on/off switch with a line saying what it does. */
function Toggle(props: {
  id: string;
  label: string;
  hint: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}): JSX.Element {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <label htmlFor={props.id} className="block cursor-pointer text-sm font-medium text-content">
          {props.label}
        </label>
        <p id={`${props.id}-hint`} className="text-xs text-muted">
          {props.hint}
        </p>
      </div>
      <input
        id={props.id}
        type="checkbox"
        role="switch"
        aria-describedby={`${props.id}-hint`}
        className="switch mt-0.5"
        checked={props.checked}
        onChange={(e) => props.onChange(e.target.checked)}
      />
    </div>
  );
}

/** A radio button drawn as a card; arrow keys move between cards of a group. */
function Choice({
  group,
  label,
  title,
  checked,
  onSelect,
  children,
}: {
  group: string;
  label: string;
  title?: string;
  checked: boolean;
  onSelect: () => void;
  children: ReactNode;
}): JSX.Element {
  return (
    <label title={title} className="block cursor-pointer">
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
    <span aria-hidden className="flex h-11 gap-0.5 overflow-hidden rounded-md p-1" style={{ background: colors.canvas }}>
      <span className="w-3 shrink-0 rounded-sm" style={{ background: colors.surface, border: `1px solid ${colors.border}` }} />
      <span
        className="flex flex-1 flex-col justify-between rounded-sm p-1"
        style={{ background: colors.surface, border: `1px solid ${colors.border}` }}
      >
        <span className="h-1 w-3/4 rounded-full" style={{ background: colors.content }} />
        <span className="h-1 w-1/2 rounded-full" style={{ background: colors.muted }} />
        <span className="h-2 w-6 rounded-sm" style={{ background: colors.accent }} />
      </span>
    </span>
  );
}
