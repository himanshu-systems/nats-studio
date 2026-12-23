/** How the app writes a moment, following Appearance → Times. */
import { useMemo } from "react";
import { useTimeStyle, type TimeStyle } from "./appearance";

type Moment = string | number | Date;

/** The time of day, for a row in a list. */
export function fmtClock(value: Moment, style: TimeStyle): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  if (style === "iso") return d.toISOString().slice(11);
  if (style === "ms")
    return d.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      fractionalSecondDigits: 3,
    });
  return d.toLocaleTimeString();
}

/** Date and time, where there is room for both. */
export function fmtDateTime(value: Moment, style: TimeStyle): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  if (style === "iso") return d.toISOString();
  if (style === "ms") return `${d.toLocaleDateString()} ${fmtClock(d, style)}`;
  return d.toLocaleString();
}

export function useTimeFormat(): { clock: (value: Moment) => string; dateTime: (value: Moment) => string } {
  const style = useTimeStyle();
  return useMemo(
    () => ({ clock: (v: Moment) => fmtClock(v, style), dateTime: (v: Moment) => fmtDateTime(v, style) }),
    [style],
  );
}
