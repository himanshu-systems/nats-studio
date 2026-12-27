import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type JSX } from "react";
import { useTextScale } from "../lib/appearance";

/** Rows drawn above and below what's in view, so scrolling shows no gaps. */
const SPARE = 20;

/**
 * A list that draws only the rows in view, so a bucket with a hundred thousand
 * keys costs no more than one with fifty. Every row is `rowHeight` pixels, and
 * taller or shorter with the text size.
 */
export function LongList<T>({
  items,
  rowHeight: designed,
  keyOf,
  children,
  className,
  label,
}: {
  items: T[];
  rowHeight: number;
  keyOf: (item: T) => string;
  children: (item: T) => ReactNode;
  className?: string;
  label: string;
}): JSX.Element {
  const rowHeight = Math.round(designed * useTextScale());
  const ref = useRef<HTMLUListElement>(null);
  const [view, setView] = useState({ top: 0, height: 0 });
  const measure = (): void => {
    const el = ref.current;
    if (!el) return;
    setView((v) => (v.top === el.scrollTop && v.height === el.clientHeight ? v : { top: el.scrollTop, height: el.clientHeight }));
  };
  useLayoutEffect(measure, [items.length]);
  useEffect(() => {
    if (!ref.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(ref.current);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A first guess of 600px until the height is known.
  const rows = Math.ceil((view.height || 600) / rowHeight) + 2 * SPARE;
  const from = Math.max(0, Math.min(Math.floor(view.top / rowHeight) - SPARE, items.length - rows));
  const shown = items.slice(from, from + rows);

  return (
    <ul ref={ref} onScroll={measure} className={className} aria-label={label}>
      <li aria-hidden style={{ height: from * rowHeight }} />
      {shown.map((item, i) => (
        <li key={keyOf(item)} style={{ height: rowHeight }} aria-setsize={items.length} aria-posinset={from + i + 1}>
          {children(item)}
        </li>
      ))}
      <li aria-hidden style={{ height: (items.length - from - shown.length) * rowHeight }} />
    </ul>
  );
}
