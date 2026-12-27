import { useEffect } from "react";
import { create } from "zustand";
import { findNavItem } from "../nav";
import { loadAppearance } from "./appearance";

/** In `localStorage`, for the next start; in `sessionStorage`, for a reload. */
const PAGE_KEY = "ns.lastPage";
const SIDEBAR_KEY = "ns.sidebarCollapsed";

function stored(key: string, store: "localStorage" | "sessionStorage" = "localStorage"): string | null {
  try {
    return window[store].getItem(key);
  } catch {
    return null;
  }
}

/**
 * The page to open on. A reload of the window, such as the one after its web
 * process died, comes back to the same page. A fresh start opens Overview,
 * unless Appearance says to carry on where you were.
 */
export function startPage(): string {
  const page = stored(PAGE_KEY, "sessionStorage") ?? (loadAppearance().reopenLastPage ? stored(PAGE_KEY) : null);
  return page && findNavItem(page) ? page : "overview";
}

interface UiState {
  /** Active nav item id (see `nav.ts`). */
  view: string;
  setView: (view: string) => void;
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  /**
   * A subject handed to Live Tail by another view — e.g. "watch this push
   * consumer's deliver subject". Live Tail pre-fills its input from this and
   * then clears it, so the same request can be made again later.
   */
  tailSubject: string | null;
  /** Queue group to watch `tailSubject` with: a push consumer that has a
   *  deliver group only delivers to subscribers in that group. */
  tailQueueGroup: string | null;
  openLiveTail: (subject: string, queueGroup?: string) => void;
  clearTailSubject: () => void;
  /**
   * A stream (and optionally consumer) handed to another JetStream view —
   * "browse this stream's messages", "open this consumer in Consumer Lab",
   * "show this stream's consumers". The target view pre-selects it and clears
   * it, like `tailSubject`.
   */
  jsTarget: JsTarget | null;
  openJetStream: (target: JsTarget) => void;
  clearJsTarget: () => void;
  /**
   * A profile for Connections to open in its editor, asked for by another
   * view ("set the monitoring URL"). Connections opens it and clears it.
   */
  profileToEdit: ProfileEditTarget | null;
  editProfile: (target: ProfileEditTarget) => void;
  clearProfileToEdit: () => void;
}

export interface ProfileEditTarget {
  id: string;
  /** A field to bring into view and focus. */
  field?: "monitorUrl";
}

export interface JsTarget {
  view: "streams" | "consumers" | "browser" | "consumerlab";
  stream: string;
  consumer?: string;
}

/** Client-only UI state: which feature view is showing, sidebar collapse. */
export const useUiStore = create<UiState>((set) => ({
  view: startPage(),
  setView: (view) => set({ view }),
  sidebarCollapsed: stored(SIDEBAR_KEY) === "true",
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
  tailSubject: null,
  tailQueueGroup: null,
  openLiveTail: (subject, queueGroup) => set({ view: "livetail", tailSubject: subject, tailQueueGroup: queueGroup ?? null }),
  clearTailSubject: () => set({ tailSubject: null, tailQueueGroup: null }),
  jsTarget: null,
  openJetStream: (target) => set({ view: target.view, jsTarget: target }),
  clearJsTarget: () => set({ jsTarget: null }),
  profileToEdit: null,
  editProfile: (target) => set({ view: "connections", profileToEdit: target }),
  clearProfileToEdit: () => set({ profileToEdit: null }),
}));

useUiStore.subscribe((state, before) => {
  try {
    if (state.view !== before.view) {
      sessionStorage.setItem(PAGE_KEY, state.view);
      localStorage.setItem(PAGE_KEY, state.view);
    }
    if (state.sidebarCollapsed !== before.sidebarCollapsed) localStorage.setItem(SIDEBAR_KEY, String(state.sidebarCollapsed));
  } catch {
    /* storage unavailable — nothing is remembered */
  }
});

/**
 * Consume a `jsTarget` addressed to `view`: calls `apply` once, then clears it.
 * Returns nothing; views keep their own selection state.
 */
export function useJsTarget(view: JsTarget["view"], apply: (t: JsTarget) => void): void {
  const target = useUiStore((s) => s.jsTarget);
  const clear = useUiStore((s) => s.clearJsTarget);
  useEffect(() => {
    if (target === null || target.view !== view) return;
    apply(target);
    clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, view, clear]);
}
