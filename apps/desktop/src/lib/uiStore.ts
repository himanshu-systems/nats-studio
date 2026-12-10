import { useEffect } from "react";
import { create } from "zustand";

interface UiState {
  /** Active nav item id (see `nav.ts`). */
  view: string;
  setView: (view: string) => void;
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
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
  view: "overview",
  setView: (view) => set({ view }),
  sidebarCollapsed: false,
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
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
