/**
 * Human-friendly formatting and parsing for JetStream sizes, counts and
 * durations, shared by the Streams and Consumers views.
 */

const BYTE_UNITS = ["KiB", "MiB", "GiB", "TiB"] as const;

/** `1536` → `"1.5 KiB"`. Binary units, like the NATS CLI. */
export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n < 1024) return `${Math.max(0, Math.round(n || 0))} B`;
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < BYTE_UNITS.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${BYTE_UNITS[i]}`;
}

/** Compact count: `1234567` → `"1.2M"`, `9500` → `"9.5k"`. */
export function fmtCount(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${trim(n / 1e9)}B`;
  if (abs >= 1e6) return `${trim(n / 1e6)}M`;
  if (abs >= 1e4) return `${trim(n / 1e3)}k`;
  return n.toLocaleString();
}

const trim = (v: number): string => (v >= 100 ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, ""));

const DURATION_UNITS: Array<[suffix: string, ms: number]> = [
  ["d", 86_400_000],
  ["h", 3_600_000],
  ["m", 60_000],
  ["s", 1000],
  ["ms", 1],
];

/** `90_000_000` → `"1d1h"`; up to two units, largest first. */
export function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  // The largest unit plus the next one down if it's non-zero: "1d1h", "12d"
  // (never "12d3s": a skipped unit would read as more precise than it is).
  const rest = Math.round(ms);
  const i = DURATION_UNITS.findIndex(([, size]) => rest >= size);
  if (i === -1) return `${rest}ms`;
  const [suffix, size] = DURATION_UNITS[i]!;
  const out = `${Math.floor(rest / size)}${suffix}`;
  const next = DURATION_UNITS[i + 1];
  if (!next) return out;
  const sub = Math.floor((rest % size) / next[1]);
  return sub > 0 ? `${out}${sub}${next[0]}` : out;
}

/**
 * Parse a duration typed by a person: `"7d"`, `"1h30m"`, `"90s"`, `"250ms"`.
 * A bare number means seconds. Blank → `undefined`; anything else invalid → `null`.
 */
export function parseDuration(raw: string): number | undefined | null {
  const t = raw.trim().toLowerCase().replace(/\s+/g, "");
  if (t === "") return undefined;
  if (/^\d+(\.\d+)?$/.test(t)) return Math.round(Number(t) * 1000);
  const re = /(\d+(?:\.\d+)?)(ms|d|h|m|s)/gy;
  let total = 0;
  let consumed = 0;
  for (let m = re.exec(t); m; m = re.exec(t)) {
    const size = DURATION_UNITS.find(([s]) => s === m![2])![1];
    total += Number(m[1]) * size;
    consumed = re.lastIndex;
  }
  return consumed === t.length && total > 0 ? Math.round(total) : null;
}

const SIZE_FACTORS: Record<string, number> = {
  b: 1,
  k: 1000,
  kb: 1000,
  kib: 1024,
  m: 1e6,
  mb: 1e6,
  mib: 1024 ** 2,
  g: 1e9,
  gb: 1e9,
  gib: 1024 ** 3,
  t: 1e12,
  tb: 1e12,
  tib: 1024 ** 4,
};

/**
 * Parse a size typed by a person: `"512MiB"`, `"1GB"`, `"64k"`, `"1048576"`.
 * A bare number means bytes. Blank → `undefined`; invalid → `null`.
 */
export function parseSize(raw: string): number | undefined | null {
  const t = raw.trim().toLowerCase().replace(/\s+/g, "");
  if (t === "") return undefined;
  const m = /^(\d+(?:\.\d+)?)([a-z]*)$/.exec(t);
  if (!m) return null;
  const factor = SIZE_FACTORS[m[2] || "b"];
  if (factor === undefined) return null;
  const v = Math.floor(Number(m[1]) * factor);
  return v > 0 ? v : null;
}

/** Parse a positive integer count. Blank → `undefined`; invalid → `null`. */
export function parseCount(raw: string): number | undefined | null {
  const t = raw.trim().replace(/[_,\s]/g, "");
  if (t === "") return undefined;
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n > 0 ? n : null;
}

/** "3 minutes ago" style age for an RFC 3339 timestamp. */
export function fmtAge(rfc3339: string, now: number = Date.now()): string {
  const t = Date.parse(rfc3339);
  if (!Number.isFinite(t)) return "—";
  const ms = Math.max(0, now - t);
  return ms < 1000 ? "just now" : `${fmtDuration(ms - (ms % 1000))} ago`;
}

/**
 * A byte count as an exact, editable input that {@link parseSize} reads back
 * to the same number: the largest binary unit that divides it, else plain bytes.
 * `undefined` → `""` (blank = unlimited).
 */
export function sizeInput(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n) || n <= 0) return "";
  for (let i = BYTE_UNITS.length - 1; i >= 0; i -= 1) {
    const f = 1024 ** (i + 1);
    if (n % f === 0) return `${n / f}${BYTE_UNITS[i]}`;
  }
  return String(n);
}

/**
 * A duration as an exact, editable input that {@link parseDuration} reads back
 * to the same number of milliseconds, e.g. `"1d1h30m"`. `undefined` → `""`.
 */
export function durationInput(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return "";
  let rest = Math.round(ms);
  let out = "";
  for (const [suffix, size] of DURATION_UNITS) {
    const q = Math.floor(rest / size);
    if (q > 0) {
      out += `${q}${suffix}`;
      rest -= q * size;
    }
  }
  return out;
}
