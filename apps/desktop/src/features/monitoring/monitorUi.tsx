/**
 * Shared building blocks for the monitoring screens (Metrics, Overview):
 * a metric tile with a units-aware value and an explanatory tooltip, and a
 * rate chart with a round-number axis and a time caption.
 */
import type { ReactNode, JSX } from "react";
import { SectionLabel, cx } from "../../components/ui";
import { InfoTip } from "../../components/InfoTip";
import { LineChart } from "../../components/Chart";
import { HISTORY_WINDOW_MS } from "../../lib/useTrafficRates";

export const IN_COLOR = "rgb(var(--c-accent))";
export const OUT_COLOR = "rgb(var(--c-series-out))";

type Tone = "default" | "warning" | "danger" | "positive";
const TONE_TEXT: Record<Tone, string> = {
  default: "text-content",
  warning: "text-warning",
  danger: "text-danger",
  positive: "text-positive",
};

/** `"293 KiB/s"` → `["293", "KiB/s"]`; a value without a unit → `[value, ""]`. */
export function splitUnit(formatted: string): [string, string] {
  const i = formatted.lastIndexOf(" ");
  return i > 0 ? [formatted.slice(0, i), formatted.slice(i + 1)] : [formatted, ""];
}

/** A label with an (i) tooltip that says what the number means and where it comes from. */
export function MetricLabel({ children, tip }: { children: ReactNode; tip?: ReactNode }): JSX.Element {
  return (
    <span className="flex items-center gap-1">
      <SectionLabel>{children}</SectionLabel>
      {tip && <InfoTip text={tip} />}
    </span>
  );
}

export function MetricTile({
  label,
  tip,
  value,
  unit,
  sub,
  tone = "default",
  testId,
}: {
  label: string;
  tip: ReactNode;
  value: string;
  unit?: string;
  sub?: ReactNode;
  tone?: Tone;
  testId?: string;
}): JSX.Element {
  return (
    <div className="min-w-0">
      <MetricLabel tip={tip}>{label}</MetricLabel>
      <div className="mt-1.5 flex items-baseline gap-1 truncate" data-testid={testId}>
        <span className={cx("text-2xl font-semibold tabular-nums", TONE_TEXT[tone])}>{value}</span>
        {unit && <span className="text-xs font-medium text-muted">{unit}</span>}
      </div>
      <div className="mt-0.5 min-h-4 truncate text-2xs tabular-nums text-muted">{sub ?? ""}</div>
    </div>
  );
}

export interface ChartLine {
  label: string;
  color: string;
  values: number[];
  /** Latest value, formatted with its unit, for the legend. */
  current: string;
  /** Sample times (ms), one per value: plots against real time. */
  times?: number[];
}

export function RateChart({
  title,
  tip,
  lines,
  formatY,
  scale,
  height = 150,
  spanSec,
  windowMs,
  formatValue,
  emptyNote = "Collecting samples…",
}: {
  title: string;
  tip?: ReactNode;
  lines: ChartLine[];
  formatY: (v: number) => string;
  scale: "decimal" | "binary";
  height?: number;
  /** Seconds of server time the plotted samples cover (left edge = that long ago). */
  spanSec?: number;
  /** Time window shown when lines carry `times` (default 60 s). */
  windowMs?: number;
  /** Hover values with units. */
  formatValue?: (v: number) => string;
  emptyNote?: string;
}): JSX.Element {
  const enough = lines.some((l) => l.values.length > 1);
  const timed = lines[0]?.times != null;
  return (
    <div className="min-w-0 border-t border-border pt-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <MetricLabel tip={tip}>{title}</MetricLabel>
        <div className="flex items-center gap-3">
          {lines.map((l, i) => (
            <span key={l.label} className="flex items-center gap-1.5 text-xs">
              <svg width="14" height="6" aria-hidden className="shrink-0">
                <line x1="1" y1="3" x2="13" y2="3" stroke={l.color} strokeWidth="2" strokeLinecap="round" strokeDasharray={i > 0 ? "3 3" : undefined} />
              </svg>
              <span className="text-muted">{l.label}</span>
              <span className="font-medium tabular-nums text-content">{l.current}</span>
            </span>
          ))}
        </div>
      </div>
      {enough ? (
        <LineChart
          series={lines.map((l, i) => ({ label: l.label, values: l.values, color: l.color, dashed: i > 0 }))}
          times={timed ? lines[0]!.times : undefined}
          windowMs={timed ? (windowMs ?? HISTORY_WINDOW_MS) : undefined}
          formatValue={formatValue}
          height={height}
          area
          niceScale={scale}
          formatY={formatY}
        />
      ) : (
        <div className="flex items-center justify-center text-xs text-faint" style={{ height }}>
          {emptyNote}
        </div>
      )}
      {!timed && (
      <div className="mt-1 flex justify-between text-2xs text-faint">
        <span>{enough && spanSec != null ? `${Math.round(spanSec)} s ago` : `last ${Math.round(HISTORY_WINDOW_MS / 1000)} s`}</span>
        <span>now</span>
      </div>
      )}
    </div>
  );
}

/** `"1h0m13s"` (Go duration from `/varz`) → `"1h 0m 13s"`. */
export function spaceDuration(goDuration: string): string {
  return goDuration.replace(/(\d)([a-zµ]+)(?=\d)/g, "$1$2 ");
}
