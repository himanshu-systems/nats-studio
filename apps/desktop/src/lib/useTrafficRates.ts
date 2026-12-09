import { useEffect, useRef, useState } from "react";
import type { ConnzDto, VarzDto } from "@bindings";
import { computeRates, trafficSample, type Counters, type TrafficSample } from "./monitorMetrics";

/** How much rate history the charts keep, by server time. */
export const HISTORY_WINDOW_MS = 60_000;

export interface RatePoint extends Counters {
  /** Server time of the sample that closed this interval. */
  atMs: number;
}

export interface TrafficRates {
  /** Latest per-second rates; `null` until two compatible samples exist. */
  rates: Counters | null;
  /** Rates over the last `HISTORY_WINDOW_MS` of server time, oldest first. */
  history: RatePoint[];
  /** The newest sample (cumulative totals), if any. */
  latest: TrafficSample | null;
  /** Why the history was last cleared: server restart, or a pause in polling. */
  lastReset: "restart" | "stale" | null;
}

/**
 * Turn successive `/varz` (or, on old servers, `/connz`) snapshots into
 * per-second client traffic rates. A server restart, a counter going
 * backwards or a long pause (view hidden) starts a fresh baseline and an
 * empty chart, rather than plotting a negative or hours-long average.
 */
export function useTrafficRates(varz: VarzDto | undefined, connz?: ConnzDto): TrafficRates {
  const prev = useRef<TrafficSample | null>(null);
  const [state, setState] = useState<TrafficRates>({ rates: null, history: [], latest: null, lastReset: null });

  useEffect(() => {
    const cur = trafficSample(varz, connz);
    if (!cur) return;
    const p = prev.current;
    if (!p || p.source !== cur.source) {
      prev.current = cur;
      setState((s) => ({ ...s, latest: cur }));
      return;
    }
    const r = computeRates(p, cur);
    if (r.kind === "duplicate") return;
    prev.current = cur;
    if (r.kind === "ok") {
      const point: RatePoint = { atMs: cur.atMs, ...r.rates };
      setState((s) => ({
        rates: r.rates,
        history: [...s.history, point].filter((h) => h.atMs > cur.atMs - HISTORY_WINDOW_MS),
        latest: cur,
        lastReset: s.lastReset,
      }));
    } else {
      const why = cur.start !== p.start ? "restart" : r.kind === "stale" ? "stale" : null;
      setState({ rates: null, history: [], latest: cur, lastReset: why });
    }
  }, [varz, connz]);

  return state;
}
