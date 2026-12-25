import { useSyncExternalStore } from "react";

/**
 * Names used lately, newest first, kept on this machine. Names only: never
 * message bodies or headers, which often carry secrets.
 */
export type RecentKind = "subject" | "queueGroup" | "stream" | "consumer" | "kvBucket" | "objectBucket";

export const MAX_RECENT = 15;

/** Subjects keep the key earlier releases wrote, so none are lost. */
const keyOf = (kind: RecentKind): string => (kind === "subject" ? "ns.recentSubjects" : `ns.recent.${kind}`);

const listeners = new Set<() => void>();
/** The same array until what's stored changes, as React needs. */
const cache = new Map<RecentKind, { raw: string | null; list: string[] }>();
const NONE: string[] = [];

export function loadRecent(kind: RecentKind, storage: Pick<Storage, "getItem"> = localStorage): string[] {
  let raw: string | null = null;
  try {
    raw = storage.getItem(keyOf(kind));
  } catch {
    // Storage unavailable: nothing to suggest.
  }
  const hit = cache.get(kind);
  if (hit && hit.raw === raw) return hit.list;
  let list = NONE;
  try {
    const parsed: unknown = JSON.parse(raw ?? "[]");
    if (Array.isArray(parsed)) list = parsed.filter((s): s is string => typeof s === "string").slice(0, MAX_RECENT);
  } catch {
    // Not ours, or damaged: start again.
  }
  cache.set(kind, { raw, list });
  return list;
}

type Writable = Pick<Storage, "getItem" | "setItem">;

function save(kind: RecentKind, list: string[], storage: Writable): string[] {
  try {
    storage.setItem(keyOf(kind), JSON.stringify(list));
  } catch {
    // Storage full or unavailable: it just won't be remembered.
  }
  listeners.forEach((changed) => changed());
  return list;
}

export function remember(kind: RecentKind, value: string, storage: Writable = localStorage): string[] {
  const v = value.trim();
  const before = loadRecent(kind, storage);
  return v === "" ? before : save(kind, [v, ...before.filter((x) => x !== v)].slice(0, MAX_RECENT), storage);
}

export function forget(kind: RecentKind, value: string, storage: Writable = localStorage): void {
  save(kind, loadRecent(kind, storage).filter((x) => x !== value), storage);
}

const subscribe = (changed: () => void): (() => void) => {
  listeners.add(changed);
  return () => listeners.delete(changed);
};

/** The list for `kind`, kept up to date. Empty when no kind is given. */
export function useRecent(kind?: RecentKind): string[] {
  return useSyncExternalStore(subscribe, () => (kind ? loadRecent(kind) : NONE));
}
