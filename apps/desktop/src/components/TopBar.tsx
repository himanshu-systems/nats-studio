import { useCallback, useState } from "react";
import { ConnectionStatus, UserAuthority } from "@bindings";
import { AUTHORITY_LABEL } from "../lib/access";
import { useUiStore } from "../lib/uiStore";
import { useActiveConnection } from "../lib/activeConnection";
import { useTheme } from "../lib/theme";
import { useWindowChrome, windowActions } from "../lib/windowChrome";
import { MOD_KEY } from "../lib/shortcuts";
import { findNavItem } from "../nav";
import { Icon } from "./Icon";
import { PageGuidePanel } from "./PageGuide";
import { AppearancePanel } from "./AppearancePanel";
import { PAGE_GUIDES } from "../lib/pageGuides";
import { Badge, cx, IconButton, StatusDot, statusMeta } from "./ui";

/**
 * Top bar: sidebar toggle, view title, connection switcher, theme and appearance.
 *
 * When the window is frameless (Linux — see `main.rs`) it doubles as the title
 * bar: the empty/title area drags the window (double-click maximizes) and
 * minimize / maximize / close are drawn at the right. Tauri v2 only honours
 * `data-tauri-drag-region` on the element itself, so every non-interactive
 * piece of the title area carries it; buttons deliberately don't.
 */
export function TopBar(): JSX.Element {
  const view = useUiStore((s) => s.view);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const item = findNavItem(view);
  const { frameless, maximized } = useWindowChrome();
  const drag = frameless ? { "data-tauri-drag-region": true } : {};
  // One panel on the right at a time; its button opens and closes it.
  const [panel, setPanel] = useState<"guide" | "appearance" | null>(null);
  const closePanel = useCallback(() => setPanel(null), []);
  const collapsed = useUiStore((s) => s.sidebarCollapsed);

  return (
    <header
      {...drag}
      className={cx(
        "flex h-14 shrink-0 items-center gap-3 border-b border-border bg-surface px-3",
        frameless && "select-none pr-1.5",
      )}
    >
      <IconButton
        icon="panel-left"
        label="Toggle sidebar"
        title={`${collapsed ? "Expand" : "Collapse"} sidebar (${MOD_KEY}+B)`}
        aria-expanded={!collapsed}
        onClick={toggleSidebar}
      />
      <div {...drag} className="flex min-w-[5em] flex-1 flex-col justify-center self-stretch">
        <div {...drag} className="flex items-center gap-2">
          <h1 {...drag} className="truncate text-sm font-semibold text-content">
            {item?.label ?? "NATS Studio"}
          </h1>
        </div>
        {item?.blurb && (
          <p {...drag} className="hidden truncate text-xs text-muted md:block">
            {item.blurb}
          </p>
        )}
      </div>
      {PAGE_GUIDES[view] && (
        <button
          type="button"
          onClick={() => setPanel((p) => (p === "guide" ? null : "guide"))}
          aria-haspopup="dialog"
          aria-expanded={panel === "guide"}
          className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-sm text-muted transition-colors hover:bg-surface-2 hover:text-content focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        >
          <Icon name="info" size={16} />
          <span className="hidden md:inline">What is this?</span>
          <span className="sr-only md:hidden">What is this page?</span>
        </button>
      )}
      <ConnectionSwitcher />
      {/* In a narrow window the title needs the room; Appearance has the same choice. */}
      <div className="hidden shrink-0 md:block">
        <ThemeToggle />
      </div>
      <IconButton
        icon="palette"
        label="Appearance"
        aria-haspopup="dialog"
        aria-expanded={panel === "appearance"}
        onClick={() => setPanel((p) => (p === "appearance" ? null : "appearance"))}
      />
      <PageGuidePanel key={view} view={view} open={panel === "guide"} onClose={closePanel} />
      <AppearancePanel open={panel === "appearance"} onClose={closePanel} />
      {frameless && <WindowControls maximized={maximized} />}
    </header>
  );
}

function WindowControls({ maximized }: { maximized: boolean }): JSX.Element {
  return (
    <div className="ml-1 flex items-center gap-0.5 border-l border-border pl-2">
      <IconButton icon="win-minimize" label="Minimize" size={16} onClick={windowActions.minimize} />
      <IconButton
        icon={maximized ? "win-restore" : "win-maximize"}
        label={maximized ? "Restore" : "Maximize"}
        size={16}
        onClick={windowActions.toggleMaximize}
      />
      <IconButton
        icon="x"
        label="Close"
        size={16}
        onClick={windowActions.close}
        className="hover:bg-danger hover:text-white"
      />
    </div>
  );
}

function ConnectionSwitcher(): JSX.Element {
  const { connections, active, setActiveId } = useActiveConnection();
  const setView = useUiStore((s) => s.setView);
  const [open, setOpen] = useState(false);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex h-9 items-center gap-2 rounded-lg border border-border bg-surface px-3 text-sm transition-colors hover:bg-surface-2"
      >
        {active ? (
          <>
            <StatusDot status={active.status} />
            <span className="max-w-[11em] truncate font-medium text-content">{active.name}</span>
            {active.authority !== UserAuthority.ReadWrite && <Badge tone="warning">{AUTHORITY_LABEL[active.authority]}</Badge>}
          </>
        ) : (
          <span className="text-muted">No connection</span>
        )}
        <Icon name="chevron-down" size={15} className="text-faint" />
      </button>

      {open && (
        <>
          <button
            type="button"
            aria-label="Close"
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div className="absolute right-0 top-11 z-50 w-72 animate-fade-in rounded-xl border border-border bg-overlay p-1.5 shadow-pop">
            <div className="px-2.5 py-1.5 text-2xs font-semibold uppercase tracking-wider text-faint">
              Active connection
            </div>
            {connections.length === 0 && (
              <p className="px-2.5 py-2 text-xs text-muted">
                No connections yet. Create a profile and connect.
              </p>
            )}
            {connections.map((c) => {
              const meta = statusMeta(c.status);
              return (
                <button
                  key={c.connectionId}
                  type="button"
                  onClick={() => {
                    setActiveId(c.connectionId);
                    setOpen(false);
                  }}
                  className={cx(
                    "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors hover:bg-surface-2",
                    active?.connectionId === c.connectionId && "bg-surface-2",
                  )}
                >
                  <StatusDot status={c.status} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-content">{c.name}</span>
                    <span className="block truncate text-xs text-muted">{meta.label}</span>
                  </span>
                  {c.status === ConnectionStatus.Connected && c.rttMs != null && (
                    <span className="text-xs tabular-nums text-faint">{c.rttMs} ms</span>
                  )}
                </button>
              );
            })}
            <div className="mt-1 border-t border-border pt-1">
              <button
                type="button"
                onClick={() => {
                  setView("connections");
                  setOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-accent transition-colors hover:bg-surface-2"
              >
                <Icon name="plus" size={16} /> Manage connections
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function ThemeToggle(): JSX.Element {
  const { resolved, toggle } = useTheme();
  return (
    <IconButton
      icon={resolved === "dark" ? "sun" : "moon"}
      label={resolved === "dark" ? "Switch to light theme" : "Switch to dark theme"}
      onClick={toggle}
    />
  );
}
