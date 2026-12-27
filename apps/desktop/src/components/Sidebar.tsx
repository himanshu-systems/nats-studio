import { useCallback, useEffect, useRef, useState, type JSX } from "react";
import { useQuery } from "@tanstack/react-query";
import { ipc } from "@bindings";
import { NAV, type NavItem } from "../nav";
import { isShortcut, MOD_KEY } from "../lib/shortcuts";
import { useUiStore } from "../lib/uiStore";
import { Logo } from "./Logo";
import { Icon } from "./Icon";
import { cx } from "./ui";
import { UpdatesDialog } from "./UpdatesDialog";
import { updateStatus, useUpdates } from "../lib/updates";

/** Width bounds for the expanded sidebar, in px. */
const MIN_W = 180;
const MAX_W = 420;
const DEFAULT_W = 236;
/** Icons only. */
const COLLAPSED_W = 64;
/** Dragging the edge to the left of this collapses the sidebar. */
const COLLAPSE_AT = 140;
const WIDTH_KEY = "ns.sidebar.width";

/** A label that fades away, without moving anything, as the sidebar narrows. */
const fading = (collapsed: boolean): string =>
  cx("whitespace-nowrap transition-opacity duration-150", collapsed && "pointer-events-none opacity-0");

/** Left navigation: brand, grouped feature sections, and the app version. */
export function Sidebar(): JSX.Element {
  const view = useUiStore((s) => s.view);
  const setView = useUiStore((s) => s.setView);
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  const setCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const toggle = useUiStore((s) => s.toggleSidebar);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  // Two plain values, so the sidebar redraws per percent rather than per packet.
  const updateText = useUpdates((s) => updateStatus(s.phase)?.text ?? null);
  const updateFailed = useUpdates((s) => updateStatus(s.phase)?.failed === true);

  // Draggable width, remembered across sessions. Collapsed mode ignores it.
  const [width, setWidth] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem(WIDTH_KEY));
      return Number.isFinite(n) && n > 0 ? Math.min(MAX_W, Math.max(MIN_W, n)) : DEFAULT_W;
    } catch {
      return DEFAULT_W;
    }
  });
  const [dragging, setDragging] = useState(false);
  const asideRef = useRef<HTMLElement>(null);

  const applyWidth = useCallback((next: number) => {
    const w = Math.min(MAX_W, Math.max(MIN_W, next));
    setWidth(w);
    try {
      localStorage.setItem(WIDTH_KEY, String(Math.round(w)));
    } catch {
      /* storage unavailable — resizing still works this session */
    }
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!isShortcut(e) || e.shiftKey || e.key.toLowerCase() !== "b") return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  useEffect(() => {
    if (!dragging) return;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
    };
  }, [dragging]);

  const { data: info } = useQuery({ queryKey: ["app", "info"], queryFn: () => ipc.app.info() });

  return (
    <aside
      ref={asideRef}
      style={{ width: collapsed ? COLLAPSED_W : width }}
      className={cx(
        "relative h-full shrink-0 border-r border-border bg-surface",
        // no width transition while dragging, or the edge lags the pointer
        !dragging && "transition-[width] duration-200 ease-out",
      )}
    >
      {/* Everything keeps its place while the width changes; what doesn't fit is clipped. */}
      <div className="flex h-full flex-col overflow-hidden">
        <div className="flex h-12 shrink-0 items-center gap-2.5 pl-[17px] pr-3">
          <span className="flex shrink-0">
            <Logo size={30} />
          </span>
          <span className={cx("whitespace-nowrap text-sm font-semibold text-content", fading(collapsed))}>
            NATS Studio
          </span>
        </div>

        <nav
          aria-label="Pages"
          className={cx("min-h-0 flex-1 space-y-2 overflow-y-auto overflow-x-hidden px-3 py-2", collapsed && "no-scrollbar")}
        >
          {NAV.map((section) => (
            <div key={section.id}>
              {/* Same height either way, so the icons below don't jump. */}
              <div className="relative mb-1 flex h-5 items-center">
                <span className={cx("px-2.5 text-xs text-faint", fading(collapsed))}>
                  {section.label}
                </span>
                <span
                  aria-hidden
                  className={cx(
                    "absolute inset-x-2 top-1/2 border-t border-border transition-opacity duration-150",
                    !collapsed && "opacity-0",
                  )}
                />
              </div>
              <div className="space-y-0.5">
                {section.items.map((item) => (
                  <NavButton
                    key={item.id}
                    item={item}
                    active={view === item.id}
                    collapsed={collapsed}
                    onClick={() => setView(item.id)}
                  />
                ))}
              </div>
            </div>
          ))}
        </nav>

        {info && (
          <button
            type="button"
            onClick={() => setUpdatesOpen(true)}
            aria-label={updateText ? `${updateText}. About and updates` : undefined}
            title={`${updateText ?? "About and updates"}. NATS Studio ${info.version}, ${info.os}/${info.arch}, ${info.buildChannel} build`}
            className={cx(
              "flex h-11 shrink-0 items-center gap-2.5 border-t border-border pl-[23px] pr-3 text-left text-2xs transition-colors hover:bg-surface-2",
              !updateText && "text-faint hover:text-content",
              updateText && (updateFailed ? "font-medium text-danger" : "font-medium text-accent"),
            )}
          >
            <Icon name={updateFailed ? "alert" : updateText ? "download" : "info"} size={17} className="shrink-0" />
            <span className={cx("min-w-0 truncate tabular-nums", fading(collapsed))}>
              {updateText ?? `Version ${info.version}`}
            </span>
          </button>
        )}
      </div>

      {info && <UpdatesDialog open={updatesOpen} onClose={() => setUpdatesOpen(false)} version={info.version} />}

      <div
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        aria-valuenow={Math.round(collapsed ? COLLAPSED_W : width)}
        aria-valuemin={COLLAPSED_W}
        aria-valuemax={MAX_W}
        title="Drag to resize or collapse. Double-click to reset. Arrow keys work too."
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture?.(e.pointerId);
          setDragging(true);
        }}
        onPointerMove={(e) => {
          if (!dragging) return;
          const x = e.clientX - (asideRef.current?.getBoundingClientRect().left ?? 0);
          setCollapsed(x < COLLAPSE_AT);
          if (x >= COLLAPSE_AT) applyWidth(x);
        }}
        onPointerUp={(e) => {
          if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
            e.currentTarget.releasePointerCapture?.(e.pointerId);
          }
          setDragging(false);
        }}
        onDoubleClick={() => {
          setCollapsed(false);
          applyWidth(DEFAULT_W);
        }}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 24 : 8;
          if (collapsed) {
            if (e.key === "ArrowRight" || e.key === "Enter") setCollapsed(false);
            else return;
          } else if (e.key === "ArrowLeft") {
            if (width <= MIN_W) setCollapsed(true);
            else applyWidth(width - step);
          } else if (e.key === "ArrowRight") applyWidth(width + step);
          else if (e.key === "Home") applyWidth(MIN_W);
          else if (e.key === "End") applyWidth(MAX_W);
          else if (e.key === "Enter") applyWidth(DEFAULT_W);
          else return;
          e.preventDefault();
        }}
        className={cx(
          "absolute inset-y-0 right-0 z-10 w-1 translate-x-1/2 cursor-col-resize transition-colors focus:outline-none",
          dragging ? "bg-accent" : "bg-transparent hover:bg-accent/60 focus-visible:bg-accent",
        )}
      />
      <span className="sr-only" role="status">
        {collapsed ? `Sidebar shows icons only. ${MOD_KEY}+B expands it.` : ""}
      </span>
    </aside>
  );
}

function NavButton({
  item,
  active,
  collapsed,
  onClick,
}: {
  item: NavItem;
  active: boolean;
  collapsed: boolean;
  onClick: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      title={collapsed ? item.label : undefined}
      aria-current={active ? "page" : undefined}
      className={cx(
        // 11px puts the 18px icon in the middle of the collapsed sidebar.
        "group flex w-full items-center gap-2.5 rounded-md px-[11px] py-1.5 text-sm transition-colors",
        // Selected as in a system sidebar: a grey row, the icon in the accent.
        active ? "bg-surface-2 font-medium text-content [&_svg]:text-accent" : "text-muted hover:bg-surface-2/60 hover:text-content",
      )}
    >
      <Icon name={item.icon} size={18} className={cx("shrink-0", active && "text-accent")} />
      <span className={cx("min-w-0 flex-1 truncate text-left", fading(collapsed))}>{item.label}</span>
      {!collapsed && !item.live && <span className="h-1.5 w-1.5 rounded-full bg-warning/70" title="Coming soon" />}
    </button>
  );
}
