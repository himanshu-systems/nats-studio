/**
 * The updater as one shared state: the dialog shows it, the sidebar sums it up,
 * and closing either loses nothing. Each phase is something that has happened,
 * not something expected to.
 */

import { useEffect } from "react";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { create } from "zustand";

export type UpdatePhase =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "up-to-date" }
  | { kind: "check-failed"; message: string }
  | { kind: "available"; update: Update }
  /** `total` is null when the server doesn't say how big the file is. */
  | { kind: "downloading"; update: Update; received: number; total: number | null; lastDataAt: number }
  /** Every byte is here; the signature is being checked. */
  | { kind: "verifying"; update: Update }
  | { kind: "download-failed"; update: Update; message: string }
  | { kind: "ready"; update: Update }
  | { kind: "installing"; update: Update }
  | { kind: "install-failed"; update: Update; message: string }
  /** Installed, but the app couldn't start itself again. */
  | { kind: "restart-failed"; update: Update; message: string };

/** A check that hasn't been answered by now has failed. */
const CHECK_TIMEOUT_MS = 30_000;
/** Without new data for this long, the download is said to have stopped. */
export const STALL_MS = 20_000;
/** Long enough after the start to stay out of its way. */
export const STARTUP_DELAY_MS = 4_000;

const CHECK_ON_START_KEY = "ns.checkUpdatesOnStart";

export function checksOnStart(): boolean {
  try {
    return localStorage.getItem(CHECK_ON_START_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setChecksOnStart(on: boolean): void {
  try {
    localStorage.setItem(CHECK_ON_START_KEY, String(on));
  } catch {
    /* storage unavailable: the choice is not remembered */
  }
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Only the newest download may move the state: one that was given up on may still answer. */
let attempt = 0;

interface UpdateStore {
  phase: UpdatePhase;
  checkNow: () => Promise<void>;
  /** The check made at start-up: says nothing unless there is something newer. */
  checkQuietly: () => Promise<void>;
  /** Also starts a stalled or failed download again. */
  download: () => Promise<void>;
  /** Install what was downloaded and start the new version. */
  install: () => Promise<void>;
  /** Drop an answer that was only true when it was given. */
  dropStaleResult: () => void;
}

export const useUpdates = create<UpdateStore>((set, get) => {
  const restart = async (update: Update): Promise<void> => {
    set({ phase: { kind: "installing", update } });
    try {
      await relaunch();
    } catch (e) {
      set({ phase: { kind: "restart-failed", update, message: errorText(e) } });
    }
  };

  return {
    phase: { kind: "idle" },

    checkNow: async () => {
      if (!["idle", "up-to-date", "check-failed", "available"].includes(get().phase.kind)) return;
      set({ phase: { kind: "checking" } });
      try {
        const update = await check({ timeout: CHECK_TIMEOUT_MS });
        set({ phase: update ? { kind: "available", update } : { kind: "up-to-date" } });
      } catch (e) {
        set({ phase: { kind: "check-failed", message: errorText(e) } });
      }
    },

    checkQuietly: async () => {
      if (get().phase.kind !== "idle") return;
      try {
        const update = await check({ timeout: CHECK_TIMEOUT_MS });
        if (update && get().phase.kind === "idle") set({ phase: { kind: "available", update } });
      } catch {
        /* offline, most likely: the dialog says so when asked to check */
      }
    },

    download: async () => {
      const { phase } = get();
      if (phase.kind !== "available" && phase.kind !== "download-failed" && phase.kind !== "downloading") return;
      const { update } = phase;
      const mine = ++attempt;
      let received = 0;
      let total: number | null = null;
      const show = (): void => set({ phase: { kind: "downloading", update, received, total, lastDataAt: Date.now() } });
      show();
      try {
        await update.download((event) => {
          // An event can arrive after the call has answered; it changes nothing then.
          const now = get().phase.kind;
          if (mine !== attempt || (now !== "downloading" && now !== "verifying")) return;
          if (event.event === "Finished") return set({ phase: { kind: "verifying", update } });
          if (event.event === "Started") total = event.data.contentLength || null;
          else received += event.data.chunkLength;
          show();
        });
        if (mine === attempt) set({ phase: { kind: "ready", update } });
      } catch (e) {
        if (mine === attempt) set({ phase: { kind: "download-failed", update, message: errorText(e) } });
      }
    },

    install: async () => {
      const { phase } = get();
      if (phase.kind === "restart-failed") return restart(phase.update);
      if (phase.kind !== "ready" && phase.kind !== "install-failed") return;
      const { update } = phase;
      set({ phase: { kind: "installing", update } });
      try {
        // On Windows the installer takes over here and the app closes.
        await update.install();
      } catch (e) {
        set({ phase: { kind: "install-failed", update, message: errorText(e) } });
        return;
      }
      await restart(update);
    },

    dropStaleResult: () => {
      const { kind } = get().phase;
      if (kind === "up-to-date" || kind === "check-failed") set({ phase: { kind: "idle" } });
    },
  };
});

/** Whole percent downloaded, never rounded up; null while the size is unknown. */
export function downloadPercent(phase: UpdatePhase): number | null {
  if (phase.kind !== "downloading" || !phase.total) return null;
  return Math.min(100, Math.floor((phase.received / phase.total) * 100));
}

/** The update in a few words, for the sidebar; null when there is nothing to say. */
export function updateStatus(phase: UpdatePhase): { text: string; failed?: boolean } | null {
  switch (phase.kind) {
    case "available":
      return { text: "Update available" };
    case "downloading": {
      const percent = downloadPercent(phase);
      return { text: percent === null ? "Downloading update" : `Downloading ${percent}%` };
    }
    case "verifying":
      return { text: "Checking download" };
    case "ready":
    case "restart-failed":
      return { text: "Restart to update" };
    case "installing":
      return { text: "Installing update" };
    case "download-failed":
    case "install-failed":
      return { text: "Update failed", failed: true };
    default:
      return null;
  }
}

/** Look for a newer version shortly after the app starts, unless that is turned off. */
export function useStartupUpdateCheck(): void {
  useEffect(() => {
    if (!checksOnStart()) return;
    const timer = setTimeout(() => void useUpdates.getState().checkQuietly(), STARTUP_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
}
