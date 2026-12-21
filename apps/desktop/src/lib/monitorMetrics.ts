/**
 * Pure math and formatting for the server monitoring views (Overview,
 * Metrics). Everything here is derived from the NATS monitoring endpoint
 * (`/varz`, `/connz`); no React, so it is unit-tested directly.
 *
 * Rates are `Δcounter / Δt`, where both counters come from the server and Δt
 * is the difference of the server's own `now` timestamps. Client wall-clock
 * time would fold polling jitter and IPC latency into every rate.
 */
import type { ConnzDto, VarzDto } from "@bindings";
import { fmtBytes } from "../features/jetstream/jsFormat";
import { sumClientTraffic, type ClientTraffic } from "./clientTraffic";

export type Counters = ClientTraffic;

/** One point-in-time reading of the cumulative client traffic counters. */
export interface TrafficSample extends Counters {
  /** Server clock (ms since epoch) when the counters were read. */
  atMs: number;
  /** Server start time; a different value means the server restarted. */
  start: string;
  /**
   * `server`: `/varz` `in_client_*`/`out_client_*` (exact, includes clients
   * that have since disconnected). `connections`: a sum over the current
   * `/connz` listing, the fallback for servers that predate those fields; it
   * misses traffic from connections that closed between two polls.
   */
  source: "server" | "connections";
}

/**
 * Parse an RFC 3339 timestamp from the server. Go prints up to nanoseconds
 * (`…15.79514225Z`); trim the fraction to milliseconds so every JS engine
 * parses it the same way. `NaN` when unparsable.
 */
export function parseServerTime(rfc3339: string | undefined): number {
  if (!rfc3339) return Number.NaN;
  const trimmed = rfc3339.replace(/(\.\d{3})\d+/, "$1");
  return Date.parse(trimmed);
}

/**
 * The client traffic counters to derive rates from. Prefers `/varz`'s
 * client-only counters; falls back to summing `/connz` (with its own `now`)
 * when the server doesn't report them. `null` if neither is usable.
 */
export function trafficSample(varz: VarzDto | undefined, connz?: ConnzDto): TrafficSample | null {
  if (!varz) return null;
  const { inClientMsgs, outClientMsgs, inClientBytes, outClientBytes } = varz;
  if (inClientMsgs != null && outClientMsgs != null && inClientBytes != null && outClientBytes != null) {
    const atMs = parseServerTime(varz.now);
    if (!Number.isFinite(atMs)) return null;
    return {
      atMs,
      start: varz.start,
      source: "server",
      inMsgs: inClientMsgs,
      outMsgs: outClientMsgs,
      inBytes: inClientBytes,
      outBytes: outClientBytes,
    };
  }
  if (!connz) return null;
  const atMs = parseServerTime(connz.now);
  if (!Number.isFinite(atMs)) return null;
  return { atMs, start: varz.start, source: "connections", ...sumClientTraffic(connz) };
}

export type RateResult =
  | { kind: "ok"; rates: Counters; dtSec: number }
  /** Same or older snapshot (e.g. a cached re-render): keep the old baseline. */
  | { kind: "duplicate" }
  /** Server restarted or a counter went backwards: start a new baseline. */
  | { kind: "reset" }
  /** Too long since the previous sample (view was paused): new baseline. */
  | { kind: "stale" };

/** Longest gap between two samples that still counts as "current" rate. */
export const MAX_SAMPLE_GAP_MS = 5000;

/**
 * Per-second rates between two samples. Never returns a negative or
 * long-window-averaged rate: a restart, counter decrease or a gap longer than
 * `maxGapMs` yields a non-`ok` result and the caller starts a new baseline.
 */
export function computeRates(prev: TrafficSample, cur: TrafficSample, maxGapMs = MAX_SAMPLE_GAP_MS): RateResult {
  if (cur.start !== prev.start) return { kind: "reset" };
  const dtMs = cur.atMs - prev.atMs;
  if (!(dtMs > 0)) return { kind: "duplicate" };
  if (dtMs > maxGapMs) return { kind: "stale" };
  // With the connection-sum fallback a counter drops whenever a busy
  // connection closes; with server counters only on restart. Either way the
  // delta is meaningless, so don't publish a (clamped-to-zero) fake rate.
  const keys = ["inMsgs", "outMsgs", "inBytes", "outBytes"] as const;
  if (keys.some((k) => cur[k] < prev[k])) return { kind: "reset" };
  const dtSec = dtMs / 1000;
  return {
    kind: "ok",
    dtSec,
    rates: {
      inMsgs: (cur.inMsgs - prev.inMsgs) / dtSec,
      outMsgs: (cur.outMsgs - prev.outMsgs) / dtSec,
      inBytes: (cur.inBytes - prev.inBytes) / dtSec,
      outBytes: (cur.outBytes - prev.outBytes) / dtSec,
    },
  };
}

// --- formatting ----------------------------------------------------------------

/**
 * A per-second count with the precision it deserves: `0.3` for trickles (a
 * message every few seconds must not read as zero), whole numbers above 10,
 * compact above 10k. No unit; see `fmtMsgRate`.
 */
export function fmtPerSec(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n < 10) return n < 0.05 ? "<0.1" : n.toFixed(1).replace(/\.0$/, "");
  if (n < 10_000) return Math.round(n).toLocaleString("en-US");
  if (n < 1e6) return `${trimNum(n / 1e3)}k`;
  return `${trimNum(n / 1e6)}M`;
}

const trimNum = (v: number): string => (v >= 100 ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, ""));

export const fmtMsgRate = (n: number): string => `${fmtPerSec(n)} msg/s`;

/** Bytes per second in binary units: `"1.5 KiB/s"`. */
export function fmtByteRate(n: number): string {
  if (Number.isFinite(n) && n > 0 && n < 1) return "<1 B/s";
  return `${fmtBytes(n)}/s`;
}

/** An exact integer with thousands separators (`"93,075"`), locale-stable. */
export const fmtInt = (n: number): string => Math.round(n).toLocaleString("en-US");

/**
 * `/varz` `cpu` is a percentage of ONE core (a busy 12-core host can report
 * 1150). `share` re-expresses it as a share of the whole machine.
 */
export function fmtCpu(cpu: number, cores: number): { perCore: string; share: string | null } {
  const v = Number.isFinite(cpu) ? Math.max(0, cpu) : 0;
  const perCore = `${v < 10 ? v.toFixed(1).replace(/\.0$/, "") : Math.round(v)}%`;
  if (!(cores > 0)) return { perCore, share: null };
  const s = v / cores;
  return { perCore, share: `${s < 10 ? s.toFixed(1).replace(/\.0$/, "") : Math.round(s)}% of ${cores} cores` };
}

// --- chart axis ----------------------------------------------------------------

/**
 * A zero-based y-axis with `steps` equal intervals whose labels are round
 * numbers. `binary` picks steps that are round in KiB/MiB/GiB (for byte
 * series), `decimal` in powers of ten. An all-zero series still gets a small,
 * honest axis (0 … 3) instead of labels like "2, 1, 1, 0".
 */
export function niceAxis(max: number, steps = 3, mode: "decimal" | "binary" = "decimal"): { top: number; ticks: number[] } {
  const m = Number.isFinite(max) && max > 0 ? max : 0;
  const minStep = mode === "binary" ? 1 : 0.1;
  let unit = 1;
  if (mode === "binary") {
    while (m / unit >= 1024 && unit < 1024 ** 4) unit *= 1024;
  }
  // Idle series: a 0…3 axis rather than one squeezed around zero.
  const raw = m === 0 ? 1 : Math.max(m / unit / steps, minStep);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const nice = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((c) => c >= raw - 1e-9) ?? 10 * mag;
  let step = nice * unit;
  if (mode === "binary") step = Math.max(1, step);
  const top = step * steps;
  // toPrecision strips float noise (0.30000000000000004 → 0.3).
  const ticks = Array.from({ length: steps + 1 }, (_, i) => Number((top - step * i).toPrecision(12)));
  return { top, ticks };
}
