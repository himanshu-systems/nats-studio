import type { JSX } from "react";
/** The items whose name contains `text`, whatever its case. */
export function matching<T>(items: T[], text: string, name: (item: T) => string): T[] {
  const wanted = text.trim().toLowerCase();
  return wanted === "" ? items : items.filter((item) => name(item).toLowerCase().includes(wanted));
}

/** The box above a long list, with how many are left when it's in use. */
export function ListFilter(props: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  shown: number;
  total: number;
}): JSX.Element {
  return (
    <div className="mb-2 shrink-0 space-y-1">
      <input
        type="search"
        className="field w-full font-mono text-xs"
        aria-label={props.label}
        placeholder={`${props.label}…`}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        spellCheck={false}
      />
      {props.value.trim() !== "" && (
        <p role="status" className="px-1 text-2xs text-muted">
          {props.shown.toLocaleString()} of {props.total.toLocaleString()} match
        </p>
      )}
    </div>
  );
}
