/**
 * A desktop app doesn't zoom like a web page. Blocks the page-zoom inputs the
 * webview would otherwise act on: Ctrl/⌘ with + - = 0, Ctrl/⌘ + scroll (and the
 * touchpad pinch Chromium reports as one), and Safari's pinch gestures.
 * On Linux, WebKitGTK's own pinch and Ctrl+scroll are stopped natively (main.rs).
 * The keys still work, on the app's own zoom setting (lib/theme.tsx).
 */
const ZOOM_KEYS = new Set(["+", "=", "-", "_", "0"]);

export function isZoomKey(e: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "key">): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && ZOOM_KEYS.has(e.key);
}

export function blockPageZoom(target: Window = window): () => void {
  const onKey = (e: KeyboardEvent): void => {
    if (isZoomKey(e)) e.preventDefault();
  };
  const onWheel = (e: WheelEvent): void => {
    if (e.ctrlKey || e.metaKey) e.preventDefault();
  };
  const onGesture = (e: Event): void => e.preventDefault();
  target.addEventListener("keydown", onKey, { capture: true });
  target.addEventListener("wheel", onWheel, { capture: true, passive: false });
  for (const g of ["gesturestart", "gesturechange", "gestureend"]) target.addEventListener(g, onGesture, { passive: false });
  return () => {
    target.removeEventListener("keydown", onKey, { capture: true });
    target.removeEventListener("wheel", onWheel, { capture: true });
    for (const g of ["gesturestart", "gesturechange", "gestureend"]) target.removeEventListener(g, onGesture);
  };
}
