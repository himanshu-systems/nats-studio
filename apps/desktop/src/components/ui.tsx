import type { ButtonHTMLAttributes, ReactNode, JSX } from "react";
import { ConnectionStatus } from "@bindings";
import { Icon } from "./Icon";

/** Join class names, dropping falsy values. */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

type Variant = "primary" | "outline" | "ghost" | "danger";
type Size = "sm" | "md";

const VARIANTS: Record<Variant, string> = {
  // Disabled goes grey rather than fading, so it can't pass for a pale button.
  primary: "bg-accent text-accent-content hover:bg-accent-hover disabled:bg-surface-2 disabled:text-faint",
  outline:
    "border border-border bg-surface text-content hover:bg-surface-2 disabled:opacity-50",
  ghost: "text-content hover:bg-surface-2 disabled:opacity-40",
  danger:
    "border border-danger/30 bg-danger/10 text-danger hover:bg-danger/20 disabled:opacity-50",
};
const SIZES: Record<Size, string> = {
  sm: "h-8 px-2.5 text-xs gap-1.5",
  md: "h-9 px-3.5 text-sm gap-2",
};

export function Button({
  variant = "primary",
  size = "md",
  icon,
  iconClassName,
  className,
  children,
  // A bare <button> submits the form around it, so "Copy" beside a form's preview
  // would save the form. Only one that asks to submit does.
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: Size;
  icon?: string;
  iconClassName?: string;
}): JSX.Element {
  return (
    <button
      type={type}
      className={cx(
        "inline-flex items-center justify-center rounded-md font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-not-allowed",
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...rest}
    >
      {icon && <Icon name={icon} size={size === "sm" ? 15 : 16} className={iconClassName} />}
      {children}
    </button>
  );
}

export function IconButton({
  icon,
  label,
  className,
  size = 18,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: string; label: string; size?: number }): JSX.Element {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={cx(
        "inline-flex h-8 w-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-content focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40",
        className,
      )}
      {...rest}
    >
      <Icon name={icon} size={size} />
    </button>
  );
}

export function Panel({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className={cx("rounded-lg border border-border bg-surface", className)}>
      {children}
    </div>
  );
}

export function SectionLabel({ children }: { children: ReactNode }): JSX.Element {
  return <span className="text-xs font-semibold text-content">{children}</span>;
}

type Tone = "neutral" | "accent" | "positive" | "warning" | "danger";
// Plain words; only what wants attention gets a tinted box.
const TONES: Record<Tone, string> = {
  neutral: "text-muted",
  accent: "text-accent",
  positive: "text-positive",
  warning: "rounded bg-warning/10 px-1.5 text-warning",
  danger: "rounded bg-danger/10 px-1.5 text-danger",
};

export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }): JSX.Element {
  return (
    <span className={cx("inline-flex items-center gap-1 whitespace-nowrap text-2xs font-medium", TONES[tone])}>
      {children}
    </span>
  );
}

const STATUS_STYLE: Record<ConnectionStatus, { dot: string; label: string; tone: Tone }> = {
  [ConnectionStatus.Connected]: { dot: "bg-positive", label: "Connected", tone: "positive" },
  [ConnectionStatus.Connecting]: { dot: "bg-warning animate-pulse", label: "Connecting", tone: "warning" },
  [ConnectionStatus.Reconnecting]: { dot: "bg-warning animate-pulse", label: "Reconnecting", tone: "warning" },
  [ConnectionStatus.Failed]: { dot: "bg-danger", label: "Failed", tone: "danger" },
  [ConnectionStatus.Disconnected]: { dot: "bg-faint", label: "Disconnected", tone: "neutral" },
};

export function StatusDot({ status }: { status: ConnectionStatus }): JSX.Element {
  return <span className={cx("h-2.5 w-2.5 shrink-0 rounded-full", STATUS_STYLE[status].dot)} />;
}

export function statusMeta(status: ConnectionStatus): { label: string; tone: Tone } {
  return { label: STATUS_STYLE[status].label, tone: STATUS_STYLE[status].tone };
}

export function SearchInput({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}): JSX.Element {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted">
        <Icon name="search" size={15} />
      </span>
      <input
        className="field pl-8"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        spellCheck={false}
      />
      {value && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => onChange("")}
          className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-content"
        >
          <Icon name="x" size={14} />
        </button>
      )}
    </div>
  );
}

/** What a pane says when it has nothing to show: what, why, and what to do. */
export function EmptyState({
  title,
  children,
  action,
  flush,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  /** Inside a pane that is already padded: line up with what is above. */
  flush?: boolean;
}): JSX.Element {
  return (
    <div className={cx("flex h-full flex-col items-start gap-2", !flush && "p-6")}>
      <h3 className="text-sm font-semibold text-content">{title}</h3>
      {children && <p className="max-w-[60ch] text-sm text-muted">{children}</p>}
      {action && <div className="pt-1">{action}</div>}
    </div>
  );
}

/** An on/off switch with a line saying what it does. */
export function Toggle(props: {
  id: string;
  label: string;
  hint: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}): JSX.Element {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <label htmlFor={props.id} className="block cursor-pointer text-sm font-medium text-content">
          {props.label}
        </label>
        <p id={`${props.id}-hint`} className="text-xs text-muted">
          {props.hint}
        </p>
      </div>
      <input
        id={props.id}
        type="checkbox"
        role="switch"
        aria-describedby={`${props.id}-hint`}
        className="switch mt-0.5"
        checked={props.checked}
        onChange={(e) => props.onChange(e.target.checked)}
      />
    </div>
  );
}
