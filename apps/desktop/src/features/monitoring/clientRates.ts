/**
 * Per-client traffic for the Metrics clients table: rates from two `/connz`
 * snapshots, matched by client id and divided by the server-clock interval,
 * plus the table's sorting and filtering. Pure, so it is tested directly.
 */
import type { ConnInfoDto, ConnzDto } from "@bindings";
import { parseServerTime } from "../../lib/monitorMetrics";

export interface ClientRate {
  inMsgs: number;
  outMsgs: number;
  inBytes: number;
  outBytes: number;
}

/**
 * Rates per client id between two snapshots. A client missing from the
 * earlier one (just connected), or whose counters went backwards (its id was
 * reused after a restart), has no rate yet.
 */
export function clientRates(prev: ConnzDto | undefined, cur: ConnzDto | undefined): Map<number, ClientRate> {
  const out = new Map<number, ClientRate>();
  if (!prev || !cur) return out;
  const dt = (parseServerTime(cur.now) - parseServerTime(prev.now)) / 1000;
  if (!Number.isFinite(dt) || dt <= 0) return out;
  const before = new Map(prev.connections.map((c) => [c.cid, c]));
  for (const c of cur.connections) {
    const p = before.get(c.cid);
    if (!p) continue;
    const d = [c.inMsgs - p.inMsgs, c.outMsgs - p.outMsgs, c.inBytes - p.inBytes, c.outBytes - p.outBytes];
    if (d.some((x) => x < 0)) continue;
    out.set(c.cid, { inMsgs: d[0]! / dt, outMsgs: d[1]! / dt, inBytes: d[2]! / dt, outBytes: d[3]! / dt });
  }
  return out;
}

export type ClientSort = "activity" | "inMsgs" | "outMsgs" | "inBytes" | "outBytes" | "subs" | "pending" | "name";

/** Highest first, except names (A–Z); ties by client id so rows don't jump. */
export function sortClients(conns: ConnInfoDto[], rates: Map<number, ClientRate>, by: ClientSort): ConnInfoDto[] {
  const r = (c: ConnInfoDto): ClientRate | undefined => rates.get(c.cid);
  const key = (c: ConnInfoDto): number => {
    switch (by) {
      case "activity":
        return (r(c)?.inMsgs ?? 0) + (r(c)?.outMsgs ?? 0);
      case "subs":
        return c.subscriptions;
      case "pending":
        return c.pendingBytes;
      case "name":
        return 0;
      default:
        return r(c)?.[by] ?? -1;
    }
  };
  return [...conns].sort((a, b) => {
    if (by === "name") return (a.name || "￿").localeCompare(b.name || "￿") || a.cid - b.cid;
    return key(b) - key(a) || a.cid - b.cid;
  });
}

/** Clients whose name, address, account, user, library or a subscription contains the text. */
export function filterClients(conns: ConnInfoDto[], text: string): ConnInfoDto[] {
  const q = text.trim().toLowerCase();
  if (q === "") return conns;
  return conns.filter((c) =>
    [c.name, `${c.ip}:${c.port}`, c.account, c.authorizedUser, c.lang, String(c.cid), ...c.subscriptionsList].some((f) =>
      f?.toLowerCase().includes(q),
    ),
  );
}

/** Pending bytes worth a warning: well on the way to the server's slow-consumer cut-off. */
export const PENDING_WARN_BYTES = 1024 * 1024;

/** Go duration units, longest first where one is a prefix of another (`ms` before `m`). */
const GO_UNITS: readonly (readonly [string, number])[] = [
  ["h", 3.6e12],
  ["ms", 1e6],
  ["m", 6e10],
  ["s", 1e9],
  ["µs", 1e3],
  ["us", 1e3],
  ["ns", 1],
];

/**
 * Nanoseconds in a Go `time.Duration` string (`1m2.5s`), or `null` if it is
 * not one. A single left-to-right pass: number, unit, number, unit, ...
 */
function parseGoDuration(d: string): number | null {
  let ns = 0;
  let i = 0;
  while (i < d.length) {
    let j = i;
    while (j < d.length && ((d[j]! >= "0" && d[j]! <= "9") || d[j] === ".")) j += 1;
    const unit = GO_UNITS.find(([name]) => d.startsWith(name, j));
    const n = Number(d.slice(i, j));
    if (j === i || !unit || Number.isNaN(n)) return null;
    ns += n * unit[1];
    i = j + unit[0].length;
  }
  return i > 0 && Number.isFinite(ns) ? ns : null;
}

/** A Go duration from /connz (`1.38506ms`, `329µs`, `1m2.5s`) with sensible precision: `1.39 ms`, `329 µs`. */
export function fmtGoDuration(d: string): string {
  const ns = parseGoDuration(d);
  if (ns === null) return d;
  const fmt = (v: number, u: string): string => `${v >= 100 ? Math.round(v) : Number(v.toPrecision(3))} ${u}`;
  if (ns < 1e3) return fmt(ns, "ns");
  if (ns < 1e6) return fmt(ns / 1e3, "µs");
  if (ns < 1e9) return fmt(ns / 1e6, "ms");
  return fmt(ns / 1e9, "s");
}
