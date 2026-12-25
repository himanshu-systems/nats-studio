import { parseDuration } from "./jsFormat";

/** Why NATS would refuse this as the name of a key-value or object bucket. */
export function bucketNameError(name: string): string | null {
  return name !== "" && !/^[A-Za-z0-9_-]+$/.test(name) ? "Letters, digits, - and _ only." : null;
}

/** A bucket's TTL as typed, in seconds or as a duration. `null`: unreadable. */
export function parseTtlSeconds(raw: string): number | undefined | null {
  const ms = parseDuration(raw);
  return typeof ms === "number" ? Math.ceil(ms / 1000) : ms;
}

export const TTL_ERROR = "Not a valid duration. Try 30s, 10m or 1h.";
