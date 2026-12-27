import { useCallback, useEffect, useRef } from "react";

/**
 * The start of a newest-first list: no more than `maxCount` items or `maxBytes`
 * of payload. The newest item always stays, however big it is.
 */
export function keepNewest<T>(list: T[], size: (item: T) => number, maxCount: number, maxBytes: number): T[] {
  let bytes = 0;
  let count = 0;
  for (const item of list) {
    bytes += size(item);
    if (count >= maxCount || (count > 0 && bytes > maxBytes)) break;
    count += 1;
  }
  return count === list.length ? list : list.slice(0, count);
}

/** Which `length` rows of `total` to draw so that row `index` is among them. */
export function rowWindow(total: number, index: number, length: number): { from: number; to: number } {
  const from = Math.max(0, Math.min(index - Math.floor(length / 2), total - length));
  return { from, to: Math.min(total, from + length) };
}

/**
 * Runs `run` once, `ms` after the first of any number of calls. A busy subject
 * then costs a few renders a second instead of one for every message.
 */
export function useCoalesced(run: () => void, ms: number): () => void {
  const latest = useRef(run);
  latest.current = run;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      timer.current = undefined;
    },
    [],
  );
  return useCallback(() => {
    timer.current ??= setTimeout(() => {
      timer.current = undefined;
      latest.current();
    }, ms);
  }, [ms]);
}
