import { useEffect, useRef, useState } from "react";

/**
 * Which of a list a page is showing: the one picked, else the first, which then
 * stays picked. One that a newer listing no longer has was deleted elsewhere:
 * it is dropped, and named in `gone` so the page can say so.
 */
export function useListChoice(
  names: string[],
  /** When the list was read (`dataUpdatedAt`); 0 before the first time. */
  listedAt: number,
  onGone?: () => void,
): { chosen: string | null; pick: (name: string | null) => void; gone: string | null } {
  const [picked, setPicked] = useState<string | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  // Only listings read after a pick can tell that it's gone: something just
  // created is picked before it's listed.
  const pickedAt = useRef(0);

  useEffect(() => {
    if (listedAt === 0) return;
    if (picked === null) {
      if (names.length > 0) setPicked(names[0]!);
    } else if (listedAt > pickedAt.current && !names.includes(picked)) {
      setGone(picked);
      setPicked(names[0] ?? null);
      onGone?.();
    }
    // Only a new listing decides.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listedAt]);

  const pick = (name: string | null): void => {
    pickedAt.current = Date.now();
    setGone(null);
    setPicked(name);
  };
  return { chosen: picked ?? names[0] ?? null, pick, gone };
}
