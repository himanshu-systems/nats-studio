import { useEffect, useState, type ReactNode } from "react";
import { cx, IconButton } from "../../components/ui";
import { Icon } from "../../components/Icon";
import type { FieldChange, HealthLevel } from "./jsModel";

// --- sorting ------------------------------------------------------------------

export interface Sort<K extends string> {
  key: K;
  dir: "asc" | "desc";
}

/** Sort rows by a column accessor; strings compare naturally, numbers numerically. */
export function sortRows<T, K extends string>(
  rows: readonly T[],
  sort: Sort<K>,
  value: (row: T, key: K) => string | number,
): T[] {
  const sign = sort.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = value(a, sort.key);
    const y = value(b, sort.key);
    const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
    return c * sign;
  });
}

/** A clickable column header; clicking the active column flips direction. */
export function SortHeader<K extends string>(props: {
  label: string;
  col: K;
  sort: Sort<K>;
  onSort: (s: Sort<K>) => void;
  align?: "left" | "right";
  className?: string;
}): JSX.Element {
  const active = props.sort.key === props.col;
  const right = props.align === "right";
  return (
    <th className={cx("px-2 py-2 font-medium", right && "text-right", props.className)} aria-sort={active ? (props.sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        onClick={() =>
          props.onSort({ key: props.col, dir: active && props.sort.dir === "desc" ? "asc" : active ? "desc" : right ? "desc" : "asc" })
        }
        className={cx("inline-flex items-center gap-0.5 hover:text-content", active ? "text-content" : "text-faint", right && "flex-row-reverse")}
      >
        {props.label}
        <Icon
          name="chevron-down"
          size={11}
          className={cx("transition-transform", !active && "opacity-0", active && props.sort.dir === "asc" && "rotate-180")}
        />
      </button>
    </th>
  );
}

/** Arrow-key navigation over a list of row ids. */
export function moveSelection(ids: readonly string[], current: string | null, key: string): string | null {
  if (ids.length === 0) return null;
  const i = current === null ? -1 : ids.indexOf(current);
  if (key === "ArrowDown") return ids[Math.min(ids.length - 1, i + 1)] ?? null;
  if (key === "ArrowUp") return ids[Math.max(0, i - 1)] ?? null;
  if (key === "Home") return ids[0] ?? null;
  if (key === "End") return ids[ids.length - 1] ?? null;
  return current;
}

// --- tabs ---------------------------------------------------------------------

export function Tabs<T extends string>(props: { tabs: readonly T[]; value: T; onChange: (t: T) => void }): JSX.Element {
  return (
    <div role="tablist" className="flex gap-1 border-b border-border px-4">
      {props.tabs.map((t) => (
        <button
          key={t}
          role="tab"
          type="button"
          aria-selected={props.value === t}
          onClick={() => props.onChange(t)}
          className={cx(
            "-mb-px border-b-2 px-2.5 py-2 text-xs font-medium transition-colors",
            props.value === t ? "border-accent text-content" : "border-transparent text-muted hover:text-content",
          )}
        >
          {t}
        </button>
      ))}
    </div>
  );
}

// --- copy ---------------------------------------------------------------------

export function useCopy(): [copied: string | null, copy: (text: string, id?: string) => void] {
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (copied === null) return;
    const t = setTimeout(() => setCopied(null), 1400);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = (text: string, id = text): void => {
    void navigator.clipboard?.writeText(text).then(() => setCopied(id));
  };
  return [copied, copy];
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }): JSX.Element {
  const [copied, copy] = useCopy();
  return (
    <IconButton
      icon={copied ? "check" : "copy"}
      label={copied ? "Copied" : label}
      size={14}
      className={cx("h-7 w-7", copied && "text-positive")}
      onClick={(e) => {
        e.stopPropagation();
        copy(text);
      }}
    />
  );
}

/** Monospace block with a copy button. */
export function CodeBlock({ code, note }: { code: string; note?: ReactNode }): JSX.Element {
  return (
    <div className="space-y-2">
      {note && <p className="text-[11px] text-muted">{note}</p>}
      <div className="relative">
        <div className="absolute right-1.5 top-1.5">
          <CopyButton text={code} />
        </div>
        <pre className="max-h-[60vh] overflow-auto rounded-lg border border-border bg-surface-2/60 p-3 pr-10 font-mono text-[11px] leading-relaxed text-content">
          {code}
        </pre>
      </div>
    </div>
  );
}

// --- layout bits ----------------------------------------------------------------

/** Two-column key/value grid for the detail pane. */
export function KV({ rows }: { rows: Array<[label: string, value: ReactNode, hint?: string]> }): JSX.Element {
  return (
    <dl className="grid grid-cols-[minmax(110px,auto)_1fr] gap-x-4 gap-y-1.5 text-xs">
      {rows.map(([k, v, hint]) => (
        <div key={k} className="contents">
          <dt className="text-muted" title={hint}>
            {k}
          </dt>
          <dd className="min-w-0 break-words font-mono text-content">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function DetailSection({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  return (
    <section className="space-y-2">
      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-faint">{title}</h3>
      {children}
    </section>
  );
}

/** Used / limit bar; shows just the value when there's no limit. */
export function UsageBar(props: { label: string; used: number; limit?: number; fmt: (n: number) => string }): JSX.Element {
  const pct = props.limit && props.limit > 0 ? Math.min(100, (props.used / props.limit) * 100) : null;
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-muted">{props.label}</span>
        <span className="font-mono tabular-nums text-content">
          {props.fmt(props.used)}
          <span className="text-faint"> / {props.limit ? props.fmt(props.limit) : "∞"}</span>
        </span>
      </div>
      {pct !== null && (
        <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
          <div
            className={cx("h-full rounded-full", pct >= 90 ? "bg-danger" : pct >= 70 ? "bg-warning" : "bg-accent")}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
    </div>
  );
}

const HEALTH_COLOR: Record<HealthLevel, string> = {
  ok: "bg-positive",
  info: "bg-accent",
  warn: "bg-warning",
};

export function HealthDot({ level, title }: { level: HealthLevel; title?: string }): JSX.Element {
  return <span title={title} className={cx("inline-block h-2 w-2 shrink-0 rounded-full", HEALTH_COLOR[level])} />;
}

/** Right-hand slide-over for create forms; Esc or the backdrop closes it. */
export function Drawer(props: { title: string; open: boolean; onClose: () => void; children: ReactNode }): JSX.Element | null {
  const { open, onClose } = props;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <button type="button" aria-label="Close" className="absolute inset-0 cursor-default bg-black/40" onClick={onClose} />
      <aside
        role="dialog"
        aria-label={props.title}
        className="relative flex h-full w-full max-w-md animate-fade-in flex-col border-l border-border bg-surface shadow-pop"
      >
        <header className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 className="text-sm font-semibold text-content">{props.title}</h2>
          <IconButton icon="x" label="Close" onClick={onClose} />
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">{props.children}</div>
      </aside>
    </div>
  );
}

/** Labelled form field with an optional hint and inline error. */
export function Field(props: { label: ReactNode; hint?: ReactNode; error?: string | null; children: ReactNode }): JSX.Element {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-content">{props.label}</span>
      {props.children}
      {props.error ? (
        <span className="block text-[11px] text-danger">{props.error}</span>
      ) : (
        props.hint && <span className="block text-[11px] text-faint">{props.hint}</span>
      )}
    </label>
  );
}

/** An edit's field-by-field changes and its consequences, shown before saving. */
export function ChangePreview(props: { changes: FieldChange[]; warnings?: string[] }): JSX.Element {
  const { changes, warnings = [] } = props;
  return (
    <div className="space-y-2 rounded-lg border border-border p-3" aria-label="Changes to save">
      <span className="text-[11px] font-semibold uppercase tracking-wider text-faint">
        {changes.length === 0 ? "No changes yet" : `Changes (${changes.length})`}
      </span>
      {changes.length > 0 && (
        <ul className="space-y-1 text-xs">
          {changes.map((c) => (
            <li key={c.label} className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-muted">{c.label}</span>
              <span className="font-mono text-faint line-through">{c.from}</span>
              <span className="text-faint">→</span>
              <span className="font-mono text-content">{c.to}</span>
            </li>
          ))}
        </ul>
      )}
      {warnings.map((w) => (
        <p key={w} className="flex gap-1.5 rounded-md bg-warning/10 px-2 py-1.5 text-[11px] text-warning">
          <Icon name="alert" className="mt-px h-3.5 w-3.5 shrink-0" />
          {w}
        </p>
      ))}
    </div>
  );
}

/** "Can't change after creation" hint for a locked edit field. */
export const LOCKED_HINT = "Can't be changed after creation.";
