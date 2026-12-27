import { useEffect, useRef, useState, type ReactNode, type JSX } from "react";
import { createPortal } from "react-dom";
import { cx, IconButton } from "./ui";

/** How long the slide takes; matches `slide-out` in tailwind.config. */
const SLIDE_MS = 180;

/** Appearance → Reduce motion, or the system's own setting. */
function motionReduced(): boolean {
  return (
    document.documentElement.dataset.motion === "reduced" ||
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

/** Open drawers, in the order they opened: Escape closes only the last. */
const stack: object[] = [];

/**
 * A panel that slides in from the right, below the title bar so the window can
 * still be moved and closed. Escape, its close button or a click beside it
 * dismisses it: it slides out again and focus goes back to where it came from.
 */
export function Drawer({
  open,
  onClose,
  label,
  closeLabel,
  title,
  footer,
  width = "26rem",
  dim = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** The dialog's accessible name. */
  label: string;
  closeLabel: string;
  title: ReactNode;
  footer?: ReactNode;
  width?: string;
  /** Darken the app behind, for panels that are read rather than tried out. */
  dim?: boolean;
  children: ReactNode;
}): JSX.Element | null {
  // Still drawn while it slides out.
  const [shown, setShown] = useState(open);
  const panelRef = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // What was last shown stays while it slides out, even if its owner has moved on.
  const last = useRef({ label, title, footer, children });
  const cameFrom = useRef<Element | null>(null);
  const wasOpen = useRef(false);
  if (open) {
    last.current = { label, title, footer, children };
    if (!wasOpen.current) cameFrom.current = document.activeElement;
    if (!shown) setShown(true);
  }
  wasOpen.current = open;

  useEffect(() => {
    if (open || !shown) return;
    if (motionReduced()) {
      setShown(false);
      return;
    }
    const timer = window.setTimeout(() => setShown(false), SLIDE_MS);
    return () => window.clearTimeout(timer);
  }, [open, shown]);

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    // A field that asked for focus keeps it; otherwise start at the close button.
    if (panel && !panel.contains(document.activeElement)) panel.querySelector<HTMLButtonElement>("button")?.focus();
    const me = {};
    stack.push(me);
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape" && stack.at(-1) === me) close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      stack.splice(stack.indexOf(me), 1);
      // Unless a click elsewhere has already moved focus on.
      const now = document.activeElement;
      if ((panel?.contains(now) || now === document.body) && cameFrom.current instanceof HTMLElement) cameFrom.current.focus();
    };
  }, [open]);

  if (!shown) return null;
  return createPortal(
    <>
      <div
        aria-hidden
        className={cx("fixed inset-x-0 bottom-0 top-14 z-40", dim && "bg-black/25", dim && (open ? "animate-fade-in" : "animate-fade-out"))}
        onClick={() => close.current()}
      />
      <aside
        ref={panelRef}
        role="dialog"
        aria-label={last.current.label}
        style={{ width: `min(${width}, 100vw)` }}
        className={cx(
          "fixed bottom-0 right-0 top-14 z-50 flex flex-col border-l border-border bg-surface shadow-pop",
          open ? "animate-slide-in" : "pointer-events-none animate-slide-out",
        )}
      >
        <header className="flex items-start gap-3 border-b border-border px-5 py-3">
          <div className="min-w-0 flex-1">{last.current.title}</div>
          <IconButton icon="x" label={closeLabel} onClick={() => close.current()} />
        </header>
        {last.current.children}
        {last.current.footer && (
          <footer className="flex items-center justify-between gap-3 border-t border-border px-5 py-3">{last.current.footer}</footer>
        )}
      </aside>
    </>,
    document.body,
  );
}
