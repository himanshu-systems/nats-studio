import { useId, useRef, useState, type JSX } from "react";
import { niceAxis } from "../lib/monitorMetrics";
import { monotonePath, nearestByTime, splitOnGaps, timeTicks, type TimePoint } from "../lib/chartMath";

export interface Series {
  label: string;
  values: number[];
  /** Explicit stroke color; defaults to the theme accent. */
  color?: string;
  /** Draw dashed, so a line that sits on top of another stays visible. */
  dashed?: boolean;
}

const DEFAULT_COLOR = "rgb(var(--c-accent))";
const W = 600;
const PAD_Y = 6;
/** Room for the y-axis labels, which grow with the text size. */
const GUTTER = "calc(3.25rem * var(--text-scale, 1))";

/**
 * Themed time-series line chart (inline SVG, no chart library).
 *
 * With `times` (ms, one per value) and `windowMs`, x is real time: the right
 * edge is the latest sample and the left edge is `windowMs` before it, so
 * the line doesn't stretch while history fills up, a missed poll shows as a
 * gap, and the axis shows `-45s … now`. Without `times`, values are spaced
 * evenly. Lines use monotone interpolation (smooth, never overshooting).
 * Hovering shows a crosshair with each series' value at that time.
 */
export function LineChart({
  series,
  times,
  windowMs,
  height = 150,
  zeroBased = false,
  area = false,
  formatY = (v) => String(Math.round(v)),
  formatValue,
  niceScale,
}: {
  series: Series[];
  /** Sample timestamps in ms, shared by every series. */
  times?: number[];
  /** Width of the time window in ms (default: the span of `times`). */
  windowMs?: number;
  height?: number;
  zeroBased?: boolean;
  /** Fill under the first series. */
  area?: boolean;
  /** Axis labels. */
  formatY?: (v: number) => string;
  /** Hover values, with units (default `formatY`). */
  formatValue?: (v: number) => string;
  /**
   * Zero-based axis with round-number gridlines (`binary` for byte series:
   * round in KiB/MiB).
   */
  niceScale?: "decimal" | "binary";
}): JSX.Element {
  const gid = useId();
  const plotRef = useRef<HTMLDivElement>(null);
  const [hoverT, setHoverT] = useState<number | null>(null);
  const H = height;
  const fmtVal = formatValue ?? formatY;

  const n = Math.max(0, ...series.map((s) => s.values.length));
  const ts = times && times.length >= n ? times.slice(0, n) : Array.from({ length: n }, (_, i) => i);
  const tEnd = ts.at(-1) ?? 0;
  const span = times && windowMs ? windowMs : Math.max(1e-9, tEnd - (ts[0] ?? 0));
  const tStart = tEnd - span;

  const pointsOf = (s: Series): TimePoint[] =>
    s.values.map((v, i) => ({ t: ts[i]!, v })).filter((p) => Number.isFinite(p.v) && p.t >= tStart);
  const pts = series.map(pointsOf);

  const all = pts.flat().map((p) => p.v);
  const dataMin = all.length ? Math.min(...all) : 0;
  const dataMax = all.length ? Math.max(...all) : 1;
  const lo = zeroBased ? Math.min(0, dataMin) : dataMin;
  let hi = dataMax;
  if (hi === lo) hi = lo + Math.abs(lo || 1) * 0.5 + 1;
  const pad = (hi - lo) * (zeroBased ? 0 : 0.12);
  const nice = niceScale ? niceAxis(dataMax, 3, niceScale) : null;
  const plotLo = nice ? 0 : lo - pad;
  const plotHi = nice ? nice.top : hi + pad;
  const plotSpan = plotHi - plotLo || 1;
  const ticks = nice ? nice.ticks : [0, 1, 2, 3].map((k) => plotHi - (plotSpan * k) / 3);

  const xFor = (t: number): number => ((t - tStart) / span) * W;
  const yFor = (v: number): number => PAD_Y + (1 - (v - plotLo) / plotSpan) * (H - 2 * PAD_Y);
  const yPct = (v: number): string => `${(yFor(v) / H) * 100}%`;
  const xPct = (t: number): string => `${(xFor(t) / W) * 100}%`;

  const segPath = (seg: TimePoint[]): string => monotonePath(seg.map((p) => [xFor(p.t), yFor(p.v)]));
  const areaPath = (seg: TimePoint[]): string =>
    seg.length < 2 ? "" : `${segPath(seg)} L${xFor(seg.at(-1)!.t).toFixed(1)},${H - PAD_Y} L${xFor(seg[0]!.t).toFixed(1)},${H - PAD_Y} Z`;

  // Hover: nearest sample to the pointer, across the shared time axis.
  const ref = pts.find((p) => p.length) ?? [];
  const hi_ = hoverT == null ? -1 : nearestByTime(ref, hoverT);
  const hoverPoint = hi_ >= 0 ? ref[hi_]! : null;
  const onMove = (e: React.MouseEvent): void => {
    const r = plotRef.current?.getBoundingClientRect();
    if (!r || r.width === 0) return;
    setHoverT(tStart + ((e.clientX - r.left) / r.width) * span);
  };
  const hoverLeftHalf = hoverPoint ? xFor(hoverPoint.t) < W / 2 : true;

  return (
    <div className="flex flex-col gap-1">
      <div className="flex" style={{ height: H }}>
        {/* y-axis gutter: labels never sit on top of the line */}
        <div className="relative shrink-0" style={{ width: GUTTER }}>
          {all.length > 0 &&
            ticks.map((t, k) => (
              <span
                key={k}
                className="absolute right-2 -translate-y-1/2 whitespace-nowrap text-2xs tabular-nums text-faint"
                style={{ top: `${((PAD_Y + ((H - 2 * PAD_Y) * k) / 3) / H) * 100}%` }}
              >
                {formatY(t)}
              </span>
            ))}
        </div>

        <div ref={plotRef} className="relative min-w-0 flex-1" onMouseMove={onMove} onMouseLeave={() => setHoverT(null)}>
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-full w-full overflow-visible" aria-hidden>
            <defs>
              {series.map((s, i) => (
                <linearGradient key={i} id={`${gid}-${i}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={s.color ?? DEFAULT_COLOR} stopOpacity={0.22} />
                  <stop offset="100%" stopColor={s.color ?? DEFAULT_COLOR} stopOpacity={0} />
                </linearGradient>
              ))}
            </defs>
            {ticks.map((_, k) => {
              const y = PAD_Y + ((H - 2 * PAD_Y) * k) / 3;
              return (
                <line
                  key={k}
                  x1="0"
                  y1={y}
                  x2={W}
                  y2={y}
                  className="stroke-border"
                  strokeWidth={1}
                  strokeDasharray={k === 3 ? undefined : "2 4"}
                  opacity={k === 3 ? 1 : 0.7}
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
            {area && pts[0] && splitOnGaps(pts[0]).map((seg, j) => <path key={`a${j}`} d={areaPath(seg)} fill={`url(#${gid}-0)`} />)}
            {pts.map((p, i) =>
              splitOnGaps(p).map((seg, j) => (
                <path
                  key={`l${i}-${j}`}
                  d={segPath(seg)}
                  fill="none"
                  stroke={series[i]!.color ?? DEFAULT_COLOR}
                  strokeWidth={series[i]!.dashed ? 1.75 : 2}
                  strokeDasharray={series[i]!.dashed ? "5 4" : undefined}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              )),
            )}
          </svg>

          {/* latest-value dots */}
          {hoverPoint == null &&
            pts.map((p, i) => {
              const last = p.at(-1);
              if (!last) return null;
              return (
                <span
                  key={`d${i}`}
                  className="pointer-events-none absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-surface"
                  style={{ left: xPct(last.t), top: yPct(last.v), background: series[i]!.color ?? DEFAULT_COLOR }}
                />
              );
            })}

          {hoverPoint && (
            <>
              <span className="pointer-events-none absolute inset-y-0 w-px bg-border" style={{ left: xPct(hoverPoint.t) }} />
              {pts.map((p, i) => {
                const q = p[nearestByTime(p, hoverPoint.t)];
                return q ? (
                  <span
                    key={`h${i}`}
                    className="pointer-events-none absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-surface"
                    style={{ left: xPct(q.t), top: yPct(q.v), background: series[i]!.color ?? DEFAULT_COLOR }}
                  />
                ) : null;
              })}
              <div
                role="tooltip"
                className="pointer-events-none absolute top-1 z-10 min-w-[7rem] rounded-md border border-border bg-surface px-2 py-1.5 text-2xs shadow-lg"
                style={hoverLeftHalf ? { left: `calc(${xPct(hoverPoint.t)} + 8px)` } : { right: `calc(100% - ${xPct(hoverPoint.t)} + 8px)` }}
              >
                {times && windowMs && (
                  <div className="mb-1 text-faint">{hoverPoint.t === tEnd ? "now" : `${Math.round((tEnd - hoverPoint.t) / 1000)} s ago`}</div>
                )}
                {pts.map((p, i) => {
                  const q = p[nearestByTime(p, hoverPoint.t)];
                  return q ? (
                    <div key={`v${i}`} className="flex items-center gap-1.5 whitespace-nowrap">
                      <span className="h-2 w-2 rounded-full" style={{ background: series[i]!.color ?? DEFAULT_COLOR }} />
                      <span className="text-muted">{series[i]!.label}</span>
                      <span className="ml-auto pl-2 font-medium tabular-nums text-content">{fmtVal(q.v)}</span>
                    </div>
                  ) : null;
                })}
              </div>
            </>
          )}
        </div>
      </div>

      {times && windowMs && (
        <div className="flex">
          <div className="shrink-0" style={{ width: GUTTER }} />
          <div className="relative h-[1.3em] flex-1 text-2xs tabular-nums text-faint">
            {timeTicks(windowMs).map((tk, k, arr) => (
              <span
                key={tk.label}
                className={`absolute ${k === 0 ? "" : k === arr.length - 1 ? "-translate-x-full" : "-translate-x-1/2"}`}
                style={{ left: `${(1 - tk.ago / windowMs) * 100}%` }}
              >
                {tk.label}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
