/** Pure helpers for the time-series chart: geometry, gaps, ticks, hover lookup. */

export interface TimePoint {
  /** Timestamp, ms (server time for monitoring data). */
  t: number;
  v: number;
}

/**
 * SVG path through the points using monotone cubic interpolation
 * (Fritsch–Carlson). It is smooth, but unlike Catmull-Rom it never
 * overshoots: a spike stays a spike and the line never dips below a value
 * that was actually measured.
 */
export function monotonePath(pts: Array<[number, number]>): string {
  const n = pts.length;
  if (n === 0) return "";
  const f = (v: number): string => v.toFixed(1);
  if (n === 1) return `M${f(pts[0]![0])},${f(pts[0]![1])}`;
  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const h = pts[i + 1]![0] - pts[i]![0];
    dx.push(h);
    slope.push(h === 0 ? 0 : (pts[i + 1]![1] - pts[i]![1]) / h);
  }
  const m: number[] = [slope[0]!];
  for (let i = 1; i < n - 1; i += 1) {
    const a = slope[i - 1]!;
    const b = slope[i]!;
    if (a * b <= 0) {
      m.push(0); // local extremum: flat tangent, so no overshoot
    } else {
      const w1 = 2 * dx[i]! + dx[i - 1]!;
      const w2 = dx[i]! + 2 * dx[i - 1]!;
      m.push((w1 + w2) / (w1 / a + w2 / b));
    }
  }
  m.push(slope[n - 2]!);
  let d = `M${f(pts[0]![0])},${f(pts[0]![1])}`;
  for (let i = 0; i < n - 1; i += 1) {
    const [x0, y0] = pts[i]!;
    const [x1, y1] = pts[i + 1]!;
    const h = dx[i]! / 3;
    d += ` C${f(x0 + h)},${f(y0 + m[i]! * h)} ${f(x1 - h)},${f(y1 - m[i + 1]! * h)} ${f(x1)},${f(y1)}`;
  }
  return d;
}

/**
 * Split a series where samples are missing (a gap longer than `factor` times
 * the typical interval), so the chart shows a break instead of a straight
 * line across time with no data.
 */
export function splitOnGaps(points: TimePoint[], factor = 2.5): TimePoint[][] {
  if (points.length < 3) return points.length ? [points] : [];
  const gaps = points.slice(1).map((p, i) => p.t - points[i]!.t).sort((a, b) => a - b);
  const typical = gaps[Math.floor(gaps.length / 2)]!;
  const out: TimePoint[][] = [[points[0]!]];
  for (let i = 1; i < points.length; i += 1) {
    if (typical > 0 && points[i]!.t - points[i - 1]!.t > typical * factor) out.push([]);
    out[out.length - 1]!.push(points[i]!);
  }
  return out;
}

/** Relative time-axis ticks across a window: `-60s … -15s, now`. */
export function timeTicks(windowMs: number, count = 4): Array<{ ago: number; label: string }> {
  const out: Array<{ ago: number; label: string }> = [];
  for (let i = count; i >= 0; i -= 1) {
    const ago = (windowMs * i) / count;
    out.push({ ago, label: i === 0 ? "now" : `-${fmtAgo(ago)}` });
  }
  return out;
}

/** `90_000` → `"1m30s"`, `15_000` → `"15s"`. */
export function fmtAgo(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m}m${r}s` : `${m}m`;
}

/** Index of the point closest in time to `t` (points sorted by time), or -1. */
export function nearestByTime(points: TimePoint[], t: number): number {
  if (points.length === 0) return -1;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.t < t) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(points[lo - 1]!.t - t) <= Math.abs(points[lo]!.t - t)) return lo - 1;
  return lo;
}
