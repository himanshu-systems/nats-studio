/** What the shortcut key is called on this machine. The app accepts either. */
export const MOD_KEY = typeof navigator !== "undefined" && /Mac/.test(navigator.platform) ? "⌘" : "Ctrl";

/** Ctrl (or ⌘) held, without Alt: the start of an app shortcut. */
export function isShortcut(e: KeyboardEvent): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey;
}
