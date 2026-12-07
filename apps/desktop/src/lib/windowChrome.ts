import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

export interface WindowChrome {
  /** The window has no native title bar, so the app must draw its controls. */
  frameless: boolean;
  maximized: boolean;
}

/**
 * Whether the app has to supply its own window controls. The backend removes the
 * native decorations on Linux (see `main.rs`); asking the window instead of
 * sniffing the OS keeps this correct if that policy ever changes. Outside Tauri
 * (unit tests, `vite dev` in a browser) there is no window to control.
 */
export function useWindowChrome(): WindowChrome {
  const [chrome, setChrome] = useState<WindowChrome>({ frameless: false, maximized: false });

  useEffect(() => {
    if (!isTauri()) return;
    const win = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;

    const refresh = async (): Promise<void> => {
      const [decorated, maximized] = await Promise.all([win.isDecorated(), win.isMaximized()]);
      if (!disposed) setChrome({ frameless: !decorated, maximized });
    };

    void refresh();
    // Maximize/restore (from our button, a double-click, or the WM) resizes.
    void win.onResized(() => void refresh()).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return chrome;
}

export const windowActions = {
  minimize: (): void => void getCurrentWindow().minimize(),
  toggleMaximize: (): void => void getCurrentWindow().toggleMaximize(),
  close: (): void => void getCurrentWindow().close(),
};
