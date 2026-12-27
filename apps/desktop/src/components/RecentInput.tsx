import type { JSX } from "react";
import { forget, useRecent, type RecentKind } from "../lib/recents";
import { Combo } from "./Combo";
import { cx } from "./ui";

/** A text input that offers what was typed there lately. */
export function RecentInput(props: {
  kind: RecentKind;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  "aria-label": string;
}): JSX.Element {
  const typed = props.value.trim().toLowerCase();
  const items = useRecent(props.kind)
    .filter((r) => r.toLowerCase() !== typed && r.toLowerCase().includes(typed))
    .slice(0, 8)
    .map((value) => ({ value, badge: "recent", onForget: () => forget(props.kind, value) }));
  return (
    <Combo
      value={props.value}
      onChange={props.onChange}
      items={items}
      aria-label={props["aria-label"]}
      placeholder={props.placeholder}
      className={cx("w-full", props.className)}
      listClassName="min-w-full w-max max-w-[28rem]"
    />
  );
}
