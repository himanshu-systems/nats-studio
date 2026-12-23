import { useEffect, useRef } from "react";

/**
 * While `open`, Escape closes this popup and goes no further, so it does not also
 * close the drawer the popup sits in and lose what was typed there. It listens on
 * the window in the capture phase because focus may be anywhere, including on the
 * button that opened the popup.
 */
export function useEscape(open: boolean, onEscape: () => void): void {
  const close = useRef(onEscape);
  close.current = onEscape;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);
}
